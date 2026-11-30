import type { GraphLink } from './graph-data.ts'

// The neighbors of a note for its local graph (issue 52, PAGE-06, R115): the
// published notes that it links to and the ones that link to it, one hop,
// from the link index of the build (`SitePages.backlinks()`), which holds
// only published notes (business rule 5).

/** How many neighbors a note page lists and draws, at most: the budget of the page (R57). */
export const LOCAL_GRAPH_NEIGHBORS = 50

/** The way of the links between a note and a neighbor. */
export type NeighborWay = 'out' | 'in' | 'both'

/** A neighbor of a note. */
export interface Neighbor {
    readonly vaultPath: string
    readonly way: NeighborWay
}

/** The link index of a build, as the graph reads it. */
export interface GraphLinks {
    /** Every link of one published note to another, in the order of the notes. */
    readonly links: readonly GraphLink[]
    /** The neighbors of a published note, in the order of the notes of the build. */
    neighborsOf(vaultPath: string): readonly Neighbor[]
    /** The number of neighbors of a note: its edges in the global graph (R122). */
    degreeOf(vaultPath: string): number
}

/**
 * The links between the published notes, from their backlinks.
 *
 * @param notes the vault paths of the published notes
 * @param backlinksOf the vault paths of the published notes that link to a note
 */
export function graphLinksOf(
    notes: readonly string[],
    backlinksOf: (vaultPath: string) => readonly string[]
): GraphLinks {
    const links: GraphLink[] = []
    const ways = new Map<string, Map<string, NeighborWay>>()
    const mark = (note: string, other: string, way: 'out' | 'in'): void => {
        let own = ways.get(note)
        if (own === undefined) {
            own = new Map()
            ways.set(note, own)
        }
        const known = own.get(other)
        own.set(other, known === undefined || known === way ? way : 'both')
    }
    for (const to of notes) {
        for (const from of backlinksOf(to)) {
            if (from === to) continue
            links.push({ from, to })
            mark(from, to, 'out')
            mark(to, from, 'in')
        }
    }
    const order = new Map(notes.map((note, index) => [note, index]))
    return {
        links,
        neighborsOf: (vaultPath) =>
            [...(ways.get(vaultPath) ?? new Map<string, NeighborWay>())]
                .map(([other, way]) => ({ vaultPath: other, way }))
                .sort(
                    (one, two) => (order.get(one.vaultPath) ?? 0) - (order.get(two.vaultPath) ?? 0)
                ),
        degreeOf: (vaultPath) => ways.get(vaultPath)?.size ?? 0
    }
}
