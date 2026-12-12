// The filter chips of the lists of the publication center (issue 248): a note
// type, a tag, or a property with an optional value. Chips of different kinds
// must all match; several chips of one kind match any of them. This module
// never imports `obsidian`: the view gives it the facts of each note, taken
// from the index of facts and from the metadata cache, never from a file.

/** A filter chip. A tag chip also matches the nested tags (`a` matches `a/b`). */
export type Chip =
    | { readonly kind: 'type'; readonly value: string }
    | { readonly kind: 'tag'; readonly value: string }
    | { readonly kind: 'property'; readonly key: string; readonly value?: string }

/** What the chips know of one note. */
export interface ChipFacts {
    /** The note type that the index of facts holds, when the note has one. */
    readonly type?: { readonly name: string; readonly displayName: string }
    /** The tags of the note, with no hash. */
    readonly tags: readonly string[]
    /** The properties of the note (its front matter). */
    readonly properties: Readonly<Record<string, unknown>>
}

function lower(text: string): string {
    return text.trim().toLowerCase()
}

/** A tag with no hash: the one form of a tag, for the chips, the facts and the labels. */
export function tagName(tag: string): string {
    return tag.trim().replace(/^#+/u, '')
}

/** A tag as it is compared: no hash, lower case. */
function tagText(tag: string): string {
    return tagName(tag).toLowerCase()
}

/** The text of a value of a property: a link `[[Note|alias]]` is its note name. */
function valueText(value: unknown): string | undefined {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        const text = String(value).trim()
        const link = /^\[\[([^\]|]*)(?:\|[^\]]*)?\]\]$/u.exec(text)
        return lower(link?.[1] ?? text)
    }
    return undefined
}

function valuesOf(value: unknown): string[] {
    const items: unknown[] = Array.isArray(value) ? (value as unknown[]) : [value]
    return items.flatMap((item) => valueText(item) ?? []).filter((text) => text !== '')
}

function matches(chip: Chip, facts: ChipFacts): boolean {
    if (chip.kind === 'type') {
        const wanted = lower(chip.value)
        return (
            facts.type !== undefined &&
            (lower(facts.type.name) === wanted || lower(facts.type.displayName) === wanted)
        )
    }
    if (chip.kind === 'tag') {
        const wanted = tagText(chip.value)
        return facts.tags.some((tag) => {
            const one = tagText(tag)
            return one === wanted || one.startsWith(`${wanted}/`)
        })
    }
    const key = lower(chip.key)
    const found = Object.entries(facts.properties).find(([name]) => lower(name) === key)
    if (found === undefined) {
        return false
    }
    const values = valuesOf(found[1])
    if (chip.value === undefined) {
        // An empty property is no property.
        return values.length > 0
    }
    const wanted = valueText(chip.value)
    return wanted !== undefined && values.includes(wanted)
}

/**
 * True when the note shows under the chips: every kind that has a chip
 * matches by one of its chips. No chip shows every note.
 */
export function matchesChips(chips: readonly Chip[], facts: ChipFacts | undefined): boolean {
    if (chips.length === 0) {
        return true
    }
    if (facts === undefined) {
        return false
    }
    return (['type', 'tag', 'property'] as const).every((kind) => {
        const ofKind = chips.filter((chip) => chip.kind === kind)
        return ofKind.length === 0 || ofKind.some((chip) => matches(chip, facts))
    })
}

/** The part of the metadata cache of Obsidian that the tags are read from. */
export interface TagCache {
    readonly tags?: readonly { readonly tag: string }[]
    readonly frontmatter?: Readonly<Record<string, unknown>>
}

/** The tags of a note, with no hash: its inline tags, then the property `tags` and `tag`. */
export function tagsOf(cache: TagCache | undefined): string[] {
    if (cache === undefined) {
        return []
    }
    const tags = (cache.tags ?? []).map((one) => one.tag)
    for (const name of ['tags', 'tag']) {
        const value = cache.frontmatter?.[name]
        const items: unknown[] = Array.isArray(value) ? (value as unknown[]) : [value]
        for (const item of items) {
            if (typeof item === 'string') {
                tags.push(...item.split(/[\s,]+/u))
            }
        }
    }
    return tags.map(tagName).filter((tag) => tag !== '')
}

/** A property chip from what the author typed: `key` or `key = value`. */
export function parsePropertyChip(text: string): Chip | undefined {
    const at = text.indexOf('=')
    const key = (at < 0 ? text : text.slice(0, at)).trim()
    if (key === '') {
        return undefined
    }
    const value = at < 0 ? '' : text.slice(at + 1).trim()
    return value === '' ? { kind: 'property', key } : { kind: 'property', key, value }
}

/** What a chip says, for the author and for a screen reader. */
export function chipLabel(chip: Chip): string {
    if (chip.kind === 'type') {
        return `Type: ${chip.value}`
    }
    if (chip.kind === 'tag') {
        return `Tag: #${tagName(chip.value)}`
    }
    return chip.value === undefined
        ? `Property: ${chip.key}`
        : `Property: ${chip.key} = ${chip.value}`
}

/** True when two chips match the same way: the same chip is added once. */
export function sameChip(one: Chip, two: Chip): boolean {
    return chipLabel(one).toLowerCase() === chipLabel(two).toLowerCase()
}
