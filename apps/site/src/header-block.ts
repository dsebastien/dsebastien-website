import { isDeepStrictEqual } from 'node:util'
import { Document, isMap, isScalar, parseDocument } from 'yaml'
import { CLASS_LICENSES, type ContentClass } from './content-class.ts'
import { readProperties } from './note-properties.ts'
import { AUTHOR } from './site.ts'

// The header block of the Markdown form of a note and of a canvas (AGENT-02,
// issue 274, decisions of the author on the issue): one YAML front matter.
// The fields of the site sit under one key, `note`, first; the properties of
// the note follow, byte for byte. Only that key is reserved: a property `note`
// of the note keeps its value under `note_property` (or the first free name
// `note_property_2`, `note_property_3`…). A `note` that a merge key (`<<`)
// brings in is lost: the header wins there. The dates are the `created` and
// `updated` properties of the note, not repeated. The download form serves the
// same bytes (URL-10). The build adds the block: the content store keeps the
// cleaned note as the tool wrote it.
//
// The block opens where the site reads properties (the rule of the reader of
// Astro, `readProperties()`), goes at the column of the first key of the map,
// after a tag, an anchor or a comment line, and writes its texts in double
// quotes, so that a reader of YAML 1.1 reads no title as a boolean or a date.
// A guard reads the result again: when the properties of the note are not the
// ones that the site reads from the cleaned note, the Markdown form is the
// cleaned note with no block (`markdownFormOf()` then warns with the id).

/** The key of the fields of the site in the header block. */
export const HEADER_KEY = 'note'

/** The key that a property `note` of the note takes in the Markdown form, when it is free. */
export const NOTE_PROPERTY_KEY = 'note_property'

/** What the header block says of a note or a canvas. */
export interface HeaderFacts {
    /** Its display title. */
    readonly title: string
    /** The absolute canonical URL of its page. */
    readonly url: string
    /** The canonical name of its note type: none for a note with no type and for a canvas. */
    readonly type?: string | undefined
    readonly contentClass: ContentClass
}

/**
 * The properties of a note as the site finds them: the rule of the reader of
 * Astro (`extractFrontmatter()`), which `readProperties()` uses. A block
 * between `+++` lines is no property for the site.
 */
const PROPERTIES = /(?:^\uFEFF?|^\s*\n)---([\s\S]*?\n)(?:---|\+\+\+)/u

/** The fields of the site, in their order. */
function fieldsOf(facts: HeaderFacts): Record<string, string> {
    const license = CLASS_LICENSES[facts.contentClass]
    return {
        title: facts.title,
        url: facts.url,
        author: AUTHOR,
        ...(facts.type === undefined ? {} : { type: facts.type }),
        license: license.id,
        ...('url' in license ? { license_url: license.url } : {}),
        content_class: facts.contentClass
    }
}

/** The block of the fields, in the block form of YAML, with each text in double quotes. */
function blockOf(fields: Record<string, string>): string {
    return new Document({ [HEADER_KEY]: fields }).toString({
        lineWidth: 0,
        defaultStringType: 'QUOTE_DOUBLE',
        defaultKeyType: 'PLAIN'
    })
}

/** The first name for a property `note` that no key of the note takes. */
function freeName(taken: ReadonlySet<unknown>): string {
    let name = NOTE_PROPERTY_KEY
    for (let number = 2; taken.has(name); number += 1)
        name = `${NOTE_PROPERTY_KEY}_${String(number)}`
    return name
}

/** The YAML of the properties with the fields of the site, and the name that a property `note` took. */
interface Joined {
    readonly yaml: string
    readonly renamed: string | undefined
}

/**
 * The YAML between the two fences with the fields of the site first, or
 * `undefined` when it is no map of keys that the block can join.
 *
 * @param yaml the text between the fences, from the end of the opening `---`
 * @param fields the fields of the site
 */
function joined(yaml: string, fields: Record<string, string>): Joined | undefined {
    const document = parseDocument(yaml, { merge: true, schema: 'core' })
    if (document.errors.length > 0) return undefined
    const { contents } = document
    // The rest of the opening line ends with the first line feed.
    const afterOpening = yaml.indexOf('\n') + 1
    if (contents === null) {
        const block = blockOf(fields)
        return {
            yaml: `${yaml.slice(0, afterOpening)}${block}${yaml.slice(afterOpening)}`,
            renamed: undefined
        }
    }
    if (!isMap(contents)) return undefined
    let text = yaml
    let renamed: string | undefined
    const own = contents.items.find((pair) => isScalar(pair.key) && pair.key.value === HEADER_KEY)
    const range = isScalar(own?.key) ? own.key.range : undefined
    if (range !== undefined) {
        renamed = freeName(
            new Set(contents.items.map((pair) => (isScalar(pair.key) ? pair.key.value : pair.key)))
        )
        text = `${text.slice(0, range[0])}${renamed}${text.slice(range[1])}`
    }
    if (contents.flow === true) {
        // The flow form (`{ "tags": ["a"] }`): the fields go in as the first
        // key, in JSON, which is YAML in the flow form.
        const start = contents.range[0] + 1
        const comma = contents.items.length > 0 ? ',' : ''
        return {
            yaml: `${text.slice(0, start)} ${JSON.stringify(HEADER_KEY)}: ${JSON.stringify(fields)}${comma}${text.slice(start)}`,
            renamed
        }
    }
    // The block form: the fields go on the line of the first key, at its
    // column, so a tag, an anchor or a comment before it stays before the map.
    const first = contents.items[0]?.key
    const at = isScalar(first) ? first.range[0] : contents.range[0]
    const lineStart = Math.max(afterOpening, text.lastIndexOf('\n', at - 1) + 1)
    const column = /^[ \t]*/u.exec(text.slice(lineStart))?.[0] ?? ''
    const block = blockOf(fields)
        .split('\n')
        .map((line) => (line === '' ? line : `${column}${line}`))
        .join('\n')
    return { yaml: `${text.slice(0, lineStart)}${block}${text.slice(lineStart)}`, renamed }
}

/**
 * True when the Markdown form keeps the properties that the site reads from
 * the cleaned note: the same keys and values, a property `note` under its new
 * name, and the fields of the site under `note`.
 */
function keepsProperties(
    markdown: string,
    form: string,
    fields: Record<string, string>,
    renamed: string | undefined
): boolean {
    try {
        const { [HEADER_KEY]: note, ...rest } = readProperties(markdown)
        const expected = renamed === undefined ? rest : { ...rest, [renamed]: note }
        const { [HEADER_KEY]: header, ...found } = readProperties(form)
        return isDeepStrictEqual(header, fields) && isDeepStrictEqual(found, expected)
    } catch {
        return false
    }
}

/**
 * The Markdown form of a note or a canvas: its text with the header block, or
 * `undefined` when the guard finds that the block would change its properties.
 *
 * @param markdown the cleaned note, or the Markdown of a canvas
 * @param facts what the block says
 */
export function withHeaderBlock(markdown: string, facts: HeaderFacts): string | undefined {
    const fields = fieldsOf(facts)
    const found = /^\uFEFF?\s*\+\+\+/u.test(markdown) ? null : PROPERTIES.exec(markdown)
    const yaml = found?.[1]
    const start =
        found === null || yaml === undefined ? -1 : found.index + found[0].length - 3 - yaml.length
    const join = yaml === undefined ? undefined : joined(yaml, fields)
    const form =
        join === undefined || yaml === undefined
            ? `---\n${blockOf(fields)}---\n${markdown}`
            : `${markdown.slice(0, start)}${join.yaml}${markdown.slice(start + yaml.length)}`
    return keepsProperties(markdown, form, fields, join?.renamed) ? form : undefined
}

/**
 * The Markdown form that the build writes: with the header block, or the
 * cleaned note as it is when the guard keeps the block out, with one warning
 * that names the id of the note (never its title). The build never stops for it.
 *
 * @param markdown the cleaned note, or the Markdown of a canvas
 * @param facts what the block says
 * @param id the id of the note or the canvas
 * @param warn where the warning goes
 */
export function markdownFormOf(
    markdown: string,
    facts: HeaderFacts,
    id: string,
    warn: (line: string) => void = console.warn
): string {
    const form = withHeaderBlock(markdown, facts)
    if (form !== undefined) return form
    warn(
        `[header-block] the Markdown form of ${id} has no header block: it would change its properties`
    )
    return markdown
}
