import type { NoteLinks } from '../publishing/changed-lists.ts'

// The links of the notes as Obsidian resolves them, for the refresh after a
// run (decision R131, issue 186). It imports no Obsidian: the plugin gives it
// the metadata cache.

/** A link of the metadata cache: its link text, with a heading or a block, without its alias. */
interface CachedLink {
    readonly link: string
}

/** What the rule needs of the cached metadata of a note. */
export interface NoteMetadata {
    readonly links?: readonly CachedLink[]
    readonly embeds?: readonly CachedLink[]
    readonly frontmatterLinks?: readonly CachedLink[]
}

/** What the rule needs of the metadata cache of Obsidian. */
export interface LinkCache<Metadata extends NoteMetadata = NoteMetadata> {
    readonly resolvedLinks: Readonly<Record<string, Readonly<Record<string, number>>>>
    getFirstLinkpathDest(linkpath: string, sourcePath: string): { readonly path: string } | null
    getCache(path: string): Metadata | null
}

/** The path of a link text: up to its heading or block, as Obsidian reads it. */
function linkpathOf(link: string): string {
    const hash = link.indexOf('#')
    return hash === -1 ? link : link.slice(0, hash)
}

/**
 * The links and the tags of the notes in Obsidian: the resolved links of a
 * note, and each link of its text, of its properties and each embed, resolved
 * from the note; its tags as `tagsOfMetadata` reads them from its metadata
 * (`getAllTags` of Obsidian: its properties and its text). `obsidianPathOf`
 * gives the path by which Obsidian knows a note of the scan, or undefined for
 * a twin (issue 114): its links and its tags are not known.
 */
export function obsidianLinks<Metadata extends NoteMetadata>(
    cache: LinkCache<Metadata>,
    obsidianPathOf: (path: string) => string | undefined,
    tagsOfMetadata: (metadata: Metadata) => readonly string[] | null
): NoteLinks {
    return {
        tagsOf: (path) => {
            const source = obsidianPathOf(path)
            const metadata = source === undefined ? null : cache.getCache(source)
            const tags = metadata === null ? null : tagsOfMetadata(metadata)
            return tags === null ? undefined : new Set(tags)
        },
        resolve: (link, from) => {
            const source = obsidianPathOf(from)
            return source === undefined
                ? undefined
                : (cache.getFirstLinkpathDest(link, source)?.path ?? undefined)
        },
        linksOf: (path) => {
            const source = obsidianPathOf(path)
            const metadata = source === undefined ? null : cache.getCache(source)
            if (source === undefined || metadata === null) {
                return undefined
            }
            const targets = new Set(Object.keys(cache.resolvedLinks[source] ?? {}))
            for (const one of [
                ...(metadata.links ?? []),
                ...(metadata.embeds ?? []),
                ...(metadata.frontmatterLinks ?? [])
            ]) {
                const target = cache.getFirstLinkpathDest(linkpathOf(one.link), source)
                if (target !== null) {
                    targets.add(target.path)
                }
            }
            return targets
        }
    }
}
