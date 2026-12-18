import { Document, isMap, isScalar, parseDocument } from 'yaml'
import { CLASS_LICENSES, type ContentClass } from './content-class.ts'
import { AUTHOR } from './site.ts'

// The header block of the Markdown form of a note and of a canvas (AGENT-02,
// issue 274, decisions of the author on the issue): one YAML front matter.
// The fields of the site sit under one key, `note`, first; the properties of
// the note follow, byte for byte. Only that key is reserved: a property `note`
// of the note keeps its value under `note_property`. The dates are the
// `created` and `updated` properties of the note, not repeated. The download
// form serves the same bytes (URL-10). The build adds the block: the content
// store keeps the cleaned note as the tool wrote it.

/** The key of the fields of the site in the header block. */
export const HEADER_KEY = 'note'

/** The key that a property `note` of the note takes in the Markdown form. */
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

/** A line that opens or closes the properties: `---` and nothing after it but spaces and tabs. */
const FENCE = /^---[ \t]*$/u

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

/**
 * The properties of a note with the fields of the site first, or `undefined`
 * when they are no map of keys that the block can join (the text is then no
 * properties for Obsidian or the site either).
 *
 * @param text the lines between the two fences, each with its line end
 * @param fields the fields of the site
 * @param block the block of the fields, in the block form of YAML
 */
function joined(text: string, fields: Record<string, string>, block: string): string | undefined {
    const document = parseDocument(text, { merge: true, schema: 'core' })
    if (document.errors.length > 0) return undefined
    const { contents } = document
    if (contents === null) return `${block}${text}`
    if (!isMap(contents)) return undefined
    let joinedText = text
    const own = contents.items.find((pair) => isScalar(pair.key) && pair.key.value === HEADER_KEY)
    const range = isScalar(own?.key) ? own.key.range : undefined
    if (range !== undefined) {
        joinedText = `${text.slice(0, range[0])}${NOTE_PROPERTY_KEY}${text.slice(range[1])}`
    }
    if (contents.flow !== true) return `${block}${joinedText}`
    // The flow form (`{ "tags": ["a"] }`): the fields go in as the first key,
    // in JSON, which is YAML in the flow form.
    const start = contents.range[0] + 1
    const comma = contents.items.length > 0 ? ',' : ''
    return `${joinedText.slice(0, start)} ${JSON.stringify(HEADER_KEY)}: ${JSON.stringify(fields)}${comma}${joinedText.slice(start)}`
}

/**
 * The Markdown form of a note or a canvas: its text with the header block.
 *
 * @param markdown the cleaned note, or the Markdown of a canvas
 * @param facts what the block says
 */
export function withHeaderBlock(markdown: string, facts: HeaderFacts): string {
    const fields = fieldsOf(facts)
    const block = new Document({ [HEADER_KEY]: fields }).toString({ lineWidth: 0 })
    const alone = `---\n${block}---\n${markdown}`
    const lines = markdown.split('\n')
    if (!FENCE.test(lines[0] ?? '')) return alone
    const close = lines.findIndex((line, index) => index > 0 && FENCE.test(line))
    if (close < 0) return alone
    const text = lines
        .slice(1, close)
        .map((line) => `${line}\n`)
        .join('')
    const properties = joined(text, fields, block)
    return properties === undefined ? alone : `---\n${properties}${lines.slice(close).join('\n')}`
}
