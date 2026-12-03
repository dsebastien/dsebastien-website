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
    readonly frontmatter?: Readonly<Record<string, unknown>>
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

/** The texts of a value of the properties, at any depth (lists and objects), numbers as texts. */
function textsOf(value: unknown): string[] {
    if (typeof value === 'string') {
        return [value]
    }
    if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') {
        return [String(value)]
    }
    if (Array.isArray(value)) {
        return value.flatMap(textsOf)
    }
    if (typeof value === 'object' && value !== null) {
        return Object.values(value).flatMap(textsOf)
    }
    return []
}

/**
 * The tags that Dataview reads itself from the properties: each value of a
 * property named `tags` or `tag` in any letter case, cut at commas and
 * spaces, with a `#` added when it has none. A superset of what it reads.
 */
function propertyTags(frontmatter: Readonly<Record<string, unknown>> | undefined): string[] {
    const tags: string[] = []
    for (const [key, value] of Object.entries(frontmatter ?? {})) {
        const name = key.toLowerCase()
        if (name !== 'tags' && name !== 'tag') {
            continue
        }
        for (const text of textsOf(value)) {
            for (const part of text.split(/[,\s]+/u)) {
                if (part !== '') {
                    tags.push(part.startsWith('#') ? part : `#${part}`)
                }
            }
        }
    }
    return tags
}

/**
 * The link paths that Dataview reads itself from the properties: each
 * `[[...]]` in a text value at any depth, up to its `|` (an escaped `\|`
 * too). A superset of what it reads.
 */
function propertyLinkpaths(frontmatter: Readonly<Record<string, unknown>> | undefined): string[] {
    const paths: string[] = []
    for (const text of textsOf(frontmatter ?? {})) {
        for (const match of text.matchAll(/\[\[([^\]]*)\]\]/gu)) {
            const inner = match[1] ?? ''
            const bar = inner.indexOf('|')
            const target = bar === -1 ? inner : inner.slice(0, bar).replace(/\\$/u, '')
            paths.push(linkpathOf(target))
        }
    }
    return paths
}

/**
 * The links and the tags of the notes in Obsidian: the resolved links of a
 * note, each link of its text, of its properties and each embed, and each
 * `[[...]]` of its property values, resolved from the note; its tags as
 * `tagsOfMetadata` reads them from its metadata (`getAllTags` of Obsidian:
 * its properties and its text), and the values of its properties `tags` and
 * `tag` as Dataview reads them. `obsidianPathOf` gives the path by which
 * Obsidian knows a note of the scan, or undefined for a twin (issue 114): its
 * links and its tags are not known.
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
            return metadata === null || tags === null
                ? undefined
                : new Set([...tags, ...propertyTags(metadata.frontmatter)])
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
            for (const linkpath of [
                ...[
                    ...(metadata.links ?? []),
                    ...(metadata.embeds ?? []),
                    ...(metadata.frontmatterLinks ?? [])
                ].map((one) => linkpathOf(one.link)),
                ...propertyLinkpaths(metadata.frontmatter)
            ]) {
                const target = cache.getFirstLinkpathDest(linkpath, source)
                if (target !== null) {
                    targets.add(target.path)
                }
            }
            return targets
        }
    }
}
