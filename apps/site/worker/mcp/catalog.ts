import { foldedForm, GRAPH_DATA_PATH, GRAPH_FACTS_PATH } from '@dsebastien-website/resolver'
import { CANVAS_LABEL } from '../../src/canvas/label.ts'
import {
    decodeEdges,
    EDGE_WAYS,
    GRAPH_FACTS_FORMAT,
    graphDataFrom,
    graphFactsFrom,
    graphHashOf,
    graphPathOf,
    NODE_FIELDS,
    type GraphData,
    type GraphFacts
} from '../../src/graph/graph-format.ts'
import { FaultOfCaller, FaultOfSite } from './faults.ts'
import { LOAD_LOOK, LOAD_TIME, LOADS_AT_ONCE, SITE_TIME } from './limits.ts'
import { fieldsOf } from './schema.ts'
import { siteUrl, type Site } from './site.ts'

// The lists of the notes and of the canvases, and the links, for the MCP
// server (issue 23), from two files of the site: the graph data file, which the graph page loads, and its
// facts. An isolate keeps them for one release only. Each call asks the
// site for its deployment record, and the kept data answers only for that
// release: a note that was taken down leaves with the release that held it.

/** A note or a canvas in a list. */
export interface Row {
    readonly title: string
    /** The canonical path of its page. */
    readonly path: string
    /** In a list of canvases: the address of its page. */
    readonly url?: string
    /** The label of its note type, or `Canvas`. */
    readonly type?: string
    /** The day of its last update. */
    readonly updated?: string
    readonly tags?: readonly string[]
    /** When the title is an alias: the title of the note. */
    readonly aliasOf?: string
    /** In a list of links: the other note links to this one (`in`), the reverse (`out`), or both. */
    readonly way?: LinkWay
}

export type LinkWay = 'in' | 'out' | 'both'

/** Rows of a list, and how many the whole list has. */
export interface Listed {
    readonly rows: Row[]
    readonly total: number
}

/** Which rows of a list a caller wants. */
export interface Wanted {
    readonly type?: string | undefined
    readonly tag?: string | undefined
    readonly offset: number
    readonly limit: number
}

const DAY = 86_400_000

/** A day of the facts as the rows show it, when it is known. */
const updatedOf = (day: number | null): Pick<Row, 'updated'> =>
    day === null ? {} : { updated: new Date(day * DAY).toISOString().slice(0, 10) }

/** Tags that the message for an unknown tag names. */
const TAGS_NAMED = 10

/** The published notes of one release, with their types, tags, days and links. */
export class Catalog {
    readonly #titles: readonly string[]
    readonly #names: readonly string[]
    readonly #folders: readonly string[]
    /** Per node: the index of its type (-1 for none) and of its folder. */
    readonly #typeOf: Int32Array
    readonly #folderOf: Int32Array
    readonly #types: readonly string[]
    readonly #edges: Uint32Array
    readonly #facts: GraphFacts
    /** Per node, the place of its tags in `tagged`. */
    readonly #tagsAt: Uint32Array
    /** The nodes, the newest update first; a note with no day comes last. */
    readonly #newest: Uint32Array

    constructor(data: GraphData, facts: GraphFacts) {
        // The places of the layout are the larger part of the file: they are not kept.
        const nodes = data.titles.length
        this.#titles = data.titles
        this.#names = data.names
        this.#folders = data.folders
        this.#types = data.types.map(([label]) => label)
        this.#edges = decodeEdges(data.edges)
        this.#facts = facts
        this.#typeOf = new Int32Array(nodes)
        this.#folderOf = new Int32Array(nodes)
        this.#tagsAt = new Uint32Array(nodes)
        let at = 0
        for (let node = 0; node < nodes; node += 1) {
            this.#typeOf[node] = data.nodes[node * NODE_FIELDS + 2] ?? -1
            this.#folderOf[node] = data.nodes[node * NODE_FIELDS + 3] ?? 0
            this.#tagsAt[node] = at
            at += 1 + (facts.tagged[at] ?? 0)
        }
        const day = (node: number): number => facts.days[node] ?? Number.NEGATIVE_INFINITY
        this.#newest = Uint32Array.from({ length: nodes }, (_, node) => node).sort((one, two) => {
            const [first, second] = [day(one), day(two)]
            return first === second ? one - two : second > first ? 1 : -1
        })
    }

    /** The notes of a type and of a tag, the newest update first. */
    list(wanted: Wanted): Listed {
        const fits = this.#fits(wanted)
        return this.#rows(wanted, (visit) => {
            for (const node of this.#newest) if (fits(node)) visit(node)
        })
    }

    /** The canvases, the newest update first; one with no day comes last. */
    canvases({ offset, limit }: Pick<Wanted, 'offset' | 'limit'>): Listed {
        const { canvases } = this.#facts
        const day = (at: number | null): number => at ?? Number.NEGATIVE_INFINITY
        const rows = canvases
            // The sort keeps the order of the paths for the canvases of one day.
            .toSorted(([, , one], [, , two]) => (one === two ? 0 : day(two) - day(one)))
            .slice(offset, offset + limit)
            .map(([title, path, updated]) => ({
                title,
                path,
                url: siteUrl(path),
                // The type that the title index gives a canvas, so `find_notes` shows the same.
                type: CANVAS_LABEL,
                ...updatedOf(updated)
            }))
        return { rows, total: canvases.length }
    }

    /** The notes that a note links to (`out`), that link to it (`in`), or both, from A to Z by path. */
    links(path: string, way: LinkWay, wanted: Wanted): Listed {
        const from = this.#nodeOf(path)
        const fits = this.#fits(wanted)
        return this.#rows(wanted, (visit) => {
            for (let edge = 0; edge * 2 < this.#edges.length; edge += 1) {
                const a = this.#edges[edge * 2] ?? 0
                const b = this.#edges[edge * 2 + 1] ?? 0
                if (a !== from && b !== from) continue
                const sign = this.#facts.ways[edge]
                const forward = from === a ? EDGE_WAYS.forward : EDGE_WAYS.back
                const own: LinkWay =
                    sign === EDGE_WAYS.both ? 'both' : sign === forward ? 'out' : 'in'
                const node = from === a ? b : a
                if ((way === 'both' || own === 'both' || own === way) && fits(node)) {
                    visit(node, own)
                }
            }
        })
    }

    #rows(
        { offset, limit }: Wanted,
        each: (visit: (node: number, way?: LinkWay) => void) => void
    ): Listed {
        const rows: Row[] = []
        let total = 0
        each((node, way) => {
            if (total >= offset && rows.length < limit) {
                rows.push({ ...this.#row(node), ...(way === undefined ? {} : { way }) })
            }
            total += 1
        })
        return { rows, total }
    }

    #row(node: number): Row {
        const title = this.#titles[node] ?? ''
        const name = this.#names[node] ?? ''
        const type = this.#types[this.#typeOf[node] ?? -1]
        const day = this.#facts.days[node] ?? null
        const tags = this.#tagsOf(node).map((tag) => this.#facts.tags[tag] ?? '')
        return {
            title,
            path: name.startsWith('/')
                ? name
                : graphPathOf(
                      this.#folders[this.#folderOf[node] ?? 0] ?? '',
                      name === '' ? title : name
                  ),
            ...(type === undefined ? {} : { type }),
            ...updatedOf(day),
            ...(tags.length === 0 ? {} : { tags })
        }
    }

    #tagsOf(node: number): number[] {
        const at = this.#tagsAt[node] ?? 0
        return this.#facts.tagged.slice(at + 1, at + 1 + (this.#facts.tagged[at] ?? 0))
    }

    /** The node of a path. The paths of all the notes would take longer to write than one search. */
    #nodeOf(path: string): number {
        const segments = path
            .slice(1)
            .split('/')
            .map((segment) => decodeURIComponent(segment.replaceAll('+', '%20')))
        const name = segments.pop() ?? ''
        const folder = this.#folders.indexOf(segments.join('/'))
        const node = this.#titles.findIndex((title, at) => {
            const own = this.#names[at] ?? ''
            return own.startsWith('/')
                ? own === path
                : this.#folderOf[at] === folder && (own === '' ? title : own) === name
        })
        if (node === -1) {
            throw new FaultOfCaller(
                'No published note has this path. Use find_notes to find the path of a note.',
                'not-found'
            )
        }
        return node
    }

    /** Whether a node has the type and the tag that a caller wants. */
    #fits({ type, tag }: Wanted): (node: number) => boolean {
        const types = type === undefined ? undefined : this.#typesOf(type)
        const tags = tag === undefined ? undefined : this.#tagsLike(tag)
        return (node) =>
            (types === undefined || types.has(this.#typeOf[node] ?? -1)) &&
            (tags === undefined || this.#tagsOf(node).some((own) => tags.has(own)))
    }

    #typesOf(type: string): Set<number> {
        const wanted = foldedForm(type.trim())
        const found = this.#types.flatMap((label, index) =>
            foldedForm(label) === wanted ? [index] : []
        )
        if (found.length === 0) {
            throw new FaultOfCaller(
                `No note type has this name. The types are: ${this.#types.join(', ')}.`,
                'not-found'
            )
        }
        return new Set(found)
    }

    /** A tag and the tags under it, as the page of the tag lists them. */
    #tagsLike(tag: string): Set<number> {
        const wanted = foldedForm(tag.trim().replace(/^#/u, ''))
        const { tags } = this.#facts
        const found = tags.flatMap((own, index) =>
            own === wanted || own.startsWith(`${wanted}/`) ? [index] : []
        )
        if (found.length === 0 || wanted === '') {
            const near = tags.filter((own) => wanted !== '' && own.includes(wanted))
            throw new FaultOfCaller(
                near.length === 0
                    ? 'No published note has this tag.'
                    : `No published note has this tag. Tags with this text: ${near.slice(0, TAGS_NAMED).join(', ')}.`,
                'not-found'
            )
        }
        return new Set(found)
    }
}

/** The release that the site serves, as its deployment record names it. */
interface Live {
    readonly content: string | null
    readonly site: string
    /** The whole name of the release: its revisions and the time of its build. */
    readonly key: string
}

const UNAVAILABLE =
    'The lists and the links of the notes are not available now. find_notes and read_note can still work.'

const OTHER_FORM =
    'The lists and the links are not available now: the site has other data than this server reads. The commands that find and read by title and path still work.'

async function liveRelease(site: Site): Promise<Live> {
    const record = fieldsOf(await site.record())
    const { contentRevision, siteRevision, builtAt } = record ?? {}
    if (
        (contentRevision !== null && typeof contentRevision !== 'string') ||
        typeof siteRevision !== 'string' ||
        typeof builtAt !== 'string'
    ) {
        throw new FaultOfSite(UNAVAILABLE)
    }
    return {
        content: contentRevision,
        site: siteRevision,
        key: JSON.stringify([contentRevision, siteRevision, builtAt])
    }
}

/** The data of a release, or `undefined` when the files are of another one. */
async function load(site: Site, live: Live): Promise<Catalog | undefined> {
    const [graph, facts] = [await site.file(GRAPH_DATA_PATH), await site.file(GRAPH_FACTS_PATH)]
    if (graph === undefined || facts === undefined) throw new FaultOfSite(UNAVAILABLE)
    const text = new TextDecoder()
    const data = graphDataFrom(JSON.parse(text.decode(graph)))
    const value: unknown = JSON.parse(text.decode(facts))
    // Another build of the site wrote them, before or after this server: a new try cannot help.
    if (fieldsOf(value)?.['version'] !== GRAPH_FACTS_FORMAT) throw new FaultOfSite(OTHER_FORM)
    let read: GraphFacts
    try {
        read = graphFactsFrom(value, data.titles.length, data.edges.length / 2)
    } catch {
        // The facts of another release can have other numbers of notes and links.
        return undefined
    }
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', graph))]
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('')
    // An output that was deployed by hand has a record with no content revision:
    // the hash is then the only check.
    const ofLive =
        live.content === null ||
        (read.release?.content === live.content && read.release.site === live.site)
    return ofLive && read.graph === graphHashOf(digest) ? new Catalog(data, read) : undefined
}

/**
 * The catalog of an isolate: a function that gives the catalog of the release
 * that the site serves at this call. It keeps one release and drops it as soon
 * as the site names another one. Files of two releases are never mixed: the
 * facts name their release and the hash of their graph. When they do not fit, it
 * reads everything again one time, then says so. A release with no content
 * revision (a build that was deployed by hand) cannot be told from another one,
 * so it is not kept.
 *
 * Calls of one release that come together use one load: the others look at the
 * kept data until it is there. They never wait for the promise of the first
 * call, which the host can stop with its request.
 */
export function keptCatalog(now: () => number): (site: Site) => Promise<Catalog> {
    let kept: { readonly key: string; readonly catalog: Catalog } | undefined
    // The loads that run. A call that the host stops never says so, so a load
    // counts for the time that it can take, and no longer.
    let loads: { readonly key: string; readonly start: number }[] = []

    /** Whether a call must wait: for the load of its release, or for a free place. */
    function mustWait(live: Live): boolean {
        loads = loads.filter(({ start }) => now() - start < SITE_TIME)
        return (
            loads.length >= LOADS_AT_ONCE ||
            (live.content !== null &&
                loads.some(({ key, start }) => key === live.key && now() - start < LOAD_TIME))
        )
    }

    return async (site) => {
        for (let round = 0; round < 2; round += 1) {
            const live = await liveRelease(site)
            if (kept?.key !== live.key) kept = undefined
            const arrival = now()
            let waited = false
            while (kept?.key !== live.key && mustWait(live)) {
                if (now() - arrival >= SITE_TIME) {
                    throw new FaultOfSite('The server is busy. Try again in some seconds.')
                }
                await new Promise((resolve) => setTimeout(resolve, LOAD_LOOK))
                waited = true
            }
            // The release can have left the site during the wait (a takedown).
            const left = async (): Promise<boolean> =>
                waited && (await liveRelease(site)).key !== live.key
            if (kept?.key === live.key) {
                const { catalog } = kept
                if (await left()) continue
                return catalog
            }
            // The place is taken before any other read: a wait between the look and the
            // place would let every call that waited start a load.
            const own = { key: live.key, start: now() }
            loads.push(own)
            try {
                if (await left()) continue
                const catalog = await load(site, live)
                if (catalog !== undefined) {
                    if (live.content !== null) kept = { key: live.key, catalog }
                    return catalog
                }
            } finally {
                loads = loads.filter((other) => other !== own)
            }
        }
        throw new FaultOfSite('The site is changing to a new version. Try again in a minute.')
    }
}
