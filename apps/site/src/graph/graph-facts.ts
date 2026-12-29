import { compareEachCodePoint as compareCodePoints } from '../../../plugin/src/publishing/order.ts'
import type { ReleaseRevisions } from '../build-environment.ts'
import { inGraphOrder, type GraphLink } from './graph-data.ts'
import {
    decodeEdges,
    EDGE_WAYS,
    GRAPH_FACTS_FORMAT,
    type GraphData,
    type GraphFacts
} from './graph-format.ts'

// The facts of the graph of a build (issue 23): the tags and the day of the
// last update of each note, the way of each edge, and the published canvases,
// for the MCP server of the site. The links are the ones of the link index that gives the backlinks of
// the pages, so a page and the server agree.

/** A published note, as the facts need it. */
export interface FactsNote {
    readonly vaultPath: string
    /** The canonical path of its page. */
    readonly path: string
    /** The folded forms of the tags whose pages list the note, parent levels too. */
    readonly tags: readonly string[]
    /** The day of its last update, `YYYY-MM-DD` with or without a time after it. */
    readonly updated: string | undefined
}

/** A canvas with a page, as the facts need it. */
export interface FactsCanvas {
    readonly title: string
    /** The canonical path of its page. */
    readonly path: string
    /** The day of its last update, as the one of a note. */
    readonly updated: string | undefined
}

const DAY = 86_400_000

/** A day as the days since 1970-01-01. */
function dayOf(date: string | undefined): number | null {
    const time = date === undefined ? Number.NaN : Date.parse(`${date.slice(0, 10)}T00:00:00Z`)
    return Number.isNaN(time) ? null : Math.round(time / DAY)
}

/** The tags without the parent levels, which the reader finds from the tag itself. */
function ownTags(tags: readonly string[]): string[] {
    return tags.filter((tag) => !tags.some((other) => other.startsWith(`${tag}/`)))
}

/** The facts of the graph data file `data`, made from the same notes and links. */
export function graphFactsOf(options: {
    readonly data: GraphData
    /** The hash of the text of `data`. */
    readonly hash: string
    readonly release: ReleaseRevisions | undefined
    readonly notes: readonly FactsNote[]
    readonly links: readonly GraphLink[]
    readonly canvases: readonly FactsCanvas[]
}): GraphFacts {
    const ordered = inGraphOrder(options.notes)
    const nodeOf = new Map(ordered.map((note, node) => [note.vaultPath, node]))
    const tagsOf = ordered.map((note) => ownTags(note.tags))
    const tags = [...new Set(tagsOf.flat())].sort(compareCodePoints)
    const tagIndex = new Map(tags.map((tag, index) => [tag, index]))
    // Each link in its own way: `from * nodes + to`.
    const links = new Set<number>()
    for (const { from, to } of options.links) {
        const one = nodeOf.get(from)
        const two = nodeOf.get(to)
        if (one !== undefined && two !== undefined) links.add(one * ordered.length + two)
    }
    const edges = decodeEdges(options.data.edges)
    const ways: string[] = []
    for (let index = 0; index + 1 < edges.length; index += 2) {
        const a = edges[index] ?? 0
        const b = edges[index + 1] ?? 0
        const forward = links.has(a * ordered.length + b)
        const back = links.has(b * ordered.length + a)
        if (!forward && !back) {
            throw new Error('an edge of the graph has no link: the facts are of other notes')
        }
        ways.push(forward ? (back ? EDGE_WAYS.both : EDGE_WAYS.forward) : EDGE_WAYS.back)
    }
    return {
        version: GRAPH_FACTS_FORMAT,
        release: options.release ?? null,
        graph: options.hash,
        tags,
        tagged: tagsOf.flatMap((own) => [own.length, ...own.map((tag) => tagIndex.get(tag) ?? 0)]),
        days: ordered.map((note) => dayOf(note.updated)),
        ways: ways.join(''),
        canvases: options.canvases
            .map(({ title, path, updated }) => [title, path, dayOf(updated)] as const)
            .sort(([, one], [, two]) => compareCodePoints(one, two))
    }
}
