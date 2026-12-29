import {
    AGENT_SEARCH_PATH,
    AGENT_SEARCH_RESULTS,
    LLMS_PATH,
    markdownPath,
    otherNotesPath,
    typeHubPath
} from '@dsebastien-website/resolver'
import { compareEachCodePoint as compareCodePoints } from '../../plugin/src/publishing/order.ts'
import { count } from './generated-pages.ts'
import { SITE_NAME } from './site.ts'

// The files for agents (AGENT-04, issue 10, decision R110), in the format of
// llmstxt.org: `/llms.txt` at the root (a reserved root name, URL-09) names
// the site, the entry points, the Markdown forms of a note (URL-10, URL-11)
// and one index per note type under `/-/llms/` (URL-08). The index of a type
// is at `/-/llms/types/<name>.txt`, beside its hub `/-/types/<name>`; the
// notes with no type are at `/-/llms/other.txt`, beside `/-/other`. A type
// with more than `LLMS_PART_ENTRIES` notes has numbered parts:
// `/-/llms/types/<name>.2.txt` (a dot is in no type name). An entry gives the
// title, the Markdown URL, the description of the page and the date of the
// last update (R85) of a note, and the post that its canonical link names when
// the main site publishes it (R90), never its text (R16, AGENT-10). Every
// published note with a page is in an index: a noindex note too (R85, R103),
// and a note whose original is on the main site (IDX-14, OPEN-22).

/** The path of the main file: the Link header of the home page names it too (issue 216). */
export { LLMS_PATH }

/** The folder of the indexes by note type. */
export const LLMS_FOLDER = '/-/llms/'

/** The most entries of one file of an index. */
export const LLMS_PART_ENTRIES = 1000

/** The label of the index of the notes with no note type, as its list names it. */
const OTHER_LABEL = 'Other notes'

/** A note of an index. */
export interface LlmsNote {
    readonly vaultPath: string
    /** The note type of the note: its canonical name and its plural label. */
    readonly type?: { readonly name: string; readonly many: string } | undefined
    /** The title of the note, as its title band shows it. */
    readonly title: string
    /** The description of its page (IDX-05). */
    readonly description: string
    /** The day of its last update (R85): `2031-03-05`. */
    readonly updated?: string | undefined
    /** The verified post on the main site that its canonical link names (IDX-11). */
    readonly original?: string | undefined
}

/** The group of an index: a note type, or the notes with no type. */
export interface LlmsGroup {
    readonly kind: 'type' | 'other'
    /** The canonical name of the note type, or `other`. */
    readonly key: string
}

/** One file of an index. */
export interface LlmsIndex extends LlmsGroup {
    /** The plural label of the note type, as its hub names it. */
    readonly label: string
    readonly path: string
    /** The number of the part, from 1. */
    readonly part: number
    /** The number of parts of the index. */
    readonly parts: number
    /** The number of notes of the whole index. */
    readonly total: number
    /** The number of the first entry of the part in the whole index, from 1. */
    readonly start: number
    /** The notes of the part, in the order of their vault paths. */
    readonly entries: readonly LlmsNote[]
}

/** A link of `/llms.txt` to a page. */
export interface LlmsLink {
    readonly title: string
    readonly path: string
    readonly description: string
}

/** A canvas of `/llms.txt` (issue 172, D20): it has no note type, so no index. */
export interface LlmsCanvas {
    /** The name of the canvas. */
    readonly title: string
    /** The vault path that the resolver reads: the vault path of the canvas with `.md`. */
    readonly vaultPath: string
    /** The description of its page. */
    readonly description: string
    /** The day of its last publication: `2031-03-05`. */
    readonly updated: string
}

/** What `/llms.txt` names. */
export interface LlmsSite {
    /** What the site is, in one sentence. */
    readonly summary: string
    /** The home page, the search, the library and the recent lists. */
    readonly entryPoints: readonly LlmsLink[]
    /** The type hubs that search engines index. */
    readonly typeHubs: readonly LlmsLink[]
    readonly indexes: readonly LlmsIndex[]
    /** The canvases with a page (issue 172). */
    readonly canvases?: readonly LlmsCanvas[] | undefined
}

function partSuffix(part: number): string {
    if (!Number.isSafeInteger(part) || part < 1) {
        throw new Error(`${String(part)} is not the number of a part`)
    }
    return part === 1 ? '' : `.${String(part)}`
}

/** The path of a part of an index, from 1. */
export function llmsIndexPath(group: LlmsGroup, part: number): string {
    if (group.kind === 'other') {
        return `${LLMS_FOLDER}other${partSuffix(part)}.txt`
    }
    // The rule of the name of a type hub refuses a name that is no type name.
    const hub = typeHubPath(group.key, 1)
    return `${LLMS_FOLDER}${hub.slice('/-/'.length)}${partSuffix(part)}.txt`
}

/** The page of the group of an index: its type hub, or the list of the notes with no type. */
function pageOf(group: LlmsGroup): string {
    return group.kind === 'other' ? otherNotesPath(1) : typeHubPath(group.key, 1)
}

/**
 * The files of the indexes of these notes: one index per note type, in the
 * order of the names of the types, then the notes with no type; the entries
 * of each in the order of their vault paths, cut into parts.
 *
 * @param labels the plural label of each type hub, by the name of the type
 */
export function llmsIndexesOf(
    notes: readonly LlmsNote[],
    labels: ReadonlyMap<string, string>
): LlmsIndex[] {
    const groups = new Map<string, { group: LlmsGroup; label: string; notes: LlmsNote[] }>()
    for (const note of notes) {
        const key = note.type?.name
        const id = key === undefined ? '' : `type:${key}`
        const group = groups.get(id) ?? {
            group: key === undefined ? { kind: 'other', key: 'other' } : { kind: 'type', key },
            label: key === undefined ? OTHER_LABEL : (labels.get(key) ?? note.type?.many ?? key),
            notes: []
        }
        group.notes.push(note)
        groups.set(id, group)
    }
    const ordered = [...groups.values()].sort(
        (one, two) =>
            Number(one.group.kind === 'other') - Number(two.group.kind === 'other') ||
            compareCodePoints(one.group.key, two.group.key)
    )
    return ordered.flatMap(({ group, label, notes: listed }) => {
        const sorted = [...listed].sort((one, two) =>
            compareCodePoints(one.vaultPath, two.vaultPath)
        )
        const parts = Math.ceil(sorted.length / LLMS_PART_ENTRIES)
        return Array.from({ length: parts }, (_, index) => ({
            ...group,
            label,
            path: llmsIndexPath(group, index + 1),
            part: index + 1,
            parts,
            total: sorted.length,
            start: index * LLMS_PART_ENTRIES + 1,
            entries: sorted.slice(index * LLMS_PART_ENTRIES, (index + 1) * LLMS_PART_ENTRIES)
        }))
    })
}

/** A text on one line. */
function oneLine(text: string): string {
    return text.replace(/\s+/gu, ' ').trim()
}

/**
 * A text of the vault on one line, as plain Markdown: a backslash, a
 * bracket, `<` and a backtick are escaped, so a title, a description, a
 * label or the summary never makes a link, an autolink or a code span. The
 * Markdown form of a canvas writes its names so too (issue 172).
 */
export function plainText(text: string): string {
    return oneLine(text).replace(/[\\[\]<`]/gu, (sign) => `\\${sign}`)
}

/** A text as the label of a Markdown link. */
function linkText(text: string): string {
    return plainText(text)
}

/** True when each `)` of a URL closes a `(` before it: Markdown then reads it as written. */
function balanced(url: string): boolean {
    let open = 0
    for (const sign of url) {
        if (sign === '(') open += 1
        if (sign === ')') {
            if (open === 0) return false
            open -= 1
        }
    }
    return open === 0
}

/** A Markdown link. A URL with a parenthesis that is not closed is written between `<` and `>`. */
export function link(title: string, url: string): string {
    return `[${linkText(title)}](${balanced(url) ? url : `<${url}>`})`
}

/** The name of a file of an index. */
function nameOf(index: LlmsIndex): string {
    return index.parts === 1
        ? index.label
        : `${index.label}, part ${String(index.part)} of ${String(index.parts)}`
}

/** The text of one file of an index. */
export function llmsIndexText(index: LlmsIndex, origin: string): string {
    const notes = `${count(index.total)} published ${index.total === 1 ? 'note' : 'notes'}`
    const which =
        index.kind === 'other'
            ? `The ${notes} with no note type on ${SITE_NAME}`
            : `The ${notes} of the type ${plainText(index.label)} on ${SITE_NAME}`
    const page = index.kind === 'other' ? 'The page of the list' : 'The page of the type'
    const lines = index.entries.map((note) => {
        const facts = [
            ...(note.updated === undefined ? [] : [`updated ${note.updated}`]),
            ...(note.original === undefined ? [] : [`original: ${note.original}`])
        ]
        const after = facts.length === 0 ? '' : ` (${facts.join('; ')})`
        const url = new URL(markdownPath(note.vaultPath), origin).href
        return `- ${link(note.title, url)}: ${plainText(note.description)}${after}`
    })
    return [
        `# ${plainText(nameOf(index))}`,
        '',
        `> ${which}, in the order of their paths. Each entry gives the title of a note, its Markdown URL, its description, the date of its last update, and the URL of its original when the main site publishes it.`,
        '',
        `${page}: ${new URL(pageOf(index), origin).href}`,
        '',
        '## Notes',
        '',
        ...lines,
        ''
    ].join('\n')
}

function linkLine(item: LlmsLink, origin: string): string {
    return `- ${link(item.title, new URL(item.path, origin).href)}: ${plainText(item.description)}`
}

/**
 * The text of `/llms.txt`.
 *
 * @param mcpServer the text on the MCP server of the site (issue 23), as Markdown
 */
export function llmsText(site: LlmsSite, origin: string, mcpServer?: string): string {
    const indexes = site.indexes.map((index) => {
        const what =
            index.parts === 1
                ? `${count(index.total)} ${index.total === 1 ? 'note' : 'notes'}`
                : `notes ${count(index.start)} to ${count(index.start + index.entries.length - 1)} of ${count(index.total)}`
        return `- ${link(nameOf(index), new URL(index.path, origin).href)}: ${what}`
    })
    const canvases = [...(site.canvases ?? [])]
        .sort((one, two) => compareCodePoints(one.vaultPath, two.vaultPath))
        .map(
            (canvas) =>
                `- ${link(canvas.title, new URL(markdownPath(canvas.vaultPath), origin).href)}: ${plainText(canvas.description)} (updated ${canvas.updated})`
        )
    const canvasForms =
        canvases.length === 0
            ? ''
            : ` Each canvas has a Markdown form too: \`${origin}/-/md/<path>.canvas.md\`, where \`${origin}/<path>.canvas\` is the address of its page; it says what the page shows. \`${origin}/<path>.canvas.md\` gives it too, as for a note.`
    const section = (title: string, lines: readonly string[]): string[] =>
        lines.length === 0 ? [] : [`## ${title}`, '', ...lines, '']
    return [
        `# ${SITE_NAME}`,
        '',
        `> ${plainText(site.summary)}`,
        '',
        `Each note has a Markdown form: \`${origin}/-/md/<path>.md\`, where \`${origin}/<path>\` is the canonical URL of the note. A request for the canonical URL of a note with the header \`Accept: text/markdown\` gets the same Markdown. So does a request for \`${origin}/<path>.md\`, the canonical URL with \`.md\` at its end, unless the request asks for HTML first: a browser is led to the page. The indexes below list every published note, one file per note type, with the title, the Markdown URL, the description and the date of the last update of each, and the URL of its original when the main site publishes it.${canvasForms}`,
        '',
        `Search the titles and the aliases of the notes: \`${origin}${AGENT_SEARCH_PATH}?q=<query>\` answers Markdown, with at most ${String(AGENT_SEARCH_RESULTS)} notes as links.`,
        '',
        ...section('MCP server', mcpServer === undefined ? [] : [mcpServer]),
        ...section(
            'Entry points',
            site.entryPoints.map((item) => linkLine(item, origin))
        ),
        ...section(
            'Note types',
            site.typeHubs.map((item) => linkLine(item, origin))
        ),
        ...section('Indexes by note type', indexes),
        ...section('Canvases', canvases)
    ].join('\n')
}

/**
 * The URLs of the Markdown links of a file for agents, as written. A `]`
 * after an odd number of backslashes is escaped text, never the end of a
 * label.
 */
export function llmsLinksOf(text: string): string[] {
    return [
        ...text.matchAll(
            /(?<=(?:^|[^\\])(?:\\\\)*)\]\((?:<([^>\n]*)>|([^\s()]*(?:\([^\s()]*\)[^\s()]*)*))\)/gu
        )
    ].map((match) => match[1] ?? match[2] ?? '')
}
