import { LIBRARY_PATH } from '@dsebastien-website/resolver'
import { count, HOME, type NoteList } from './generated-pages.ts'
import { link, LLMS_PATH, plainText } from './llms.ts'
import type { StartHereNote } from './home.ts'
import { SITE_NAME } from './site.ts'

// The Markdown form of the home page (issue 215): the one generated page with
// a Markdown form (decision of the author); every other generated page stays
// HTML. A request that prefers Markdown gets it at `/` (URL-11), and
// `/-/md/-/index.md` gives it too. It holds the site name, its description and
// its links, with absolute addresses, and no text of a note. A title or a
// label is plain Markdown (`plainText()`): it never makes a link.

/** The lines of a section, or none when it has no line. */
function section(title: string, lines: readonly string[]): string[] {
    return lines.length === 0 ? [] : [`## ${title}`, '', ...lines, '']
}

/** A link line of a list, with what it counts. */
function linkLine(title: string, path: string, origin: string, after = ''): string {
    return `- ${link(title, new URL(path, origin).href)}${after === '' ? '' : `: ${after}`}`
}

function notesCount(value: number): string {
    return `${count(value)} ${value === 1 ? 'note' : 'notes'}`
}

/** What the form says about the Markdown of the site, for an agent. */
function forAgents(origin: string): string {
    return `Each note of this site answers Markdown to a request whose \`Accept\` header prefers \`text/markdown\`, and so does this page; the Markdown of a note is also at \`${origin}/-/md/<path>.md\`. The index for agents: ${link('llms.txt', new URL(LLMS_PATH, origin).href)}`
}

/** What the home page links to. */
export interface HomeForm {
    readonly typeHubs: readonly NoteList[]
    readonly otherNotes: NoteList | undefined
    readonly recentLists: readonly NoteList[]
    readonly library: { readonly hubs: readonly NoteList[] }
    readonly startHere: readonly StartHereNote[]
}

/** The Markdown form of the home page: the site, the "start here" notes, its type hubs, the library, the recent lists and `/llms.txt`. */
export function homeForm(site: HomeForm, origin: string): string {
    const first = (list: NoteList): string => list.pages[0]?.path ?? '/'
    const hubs = [...site.typeHubs, ...(site.otherNotes === undefined ? [] : [site.otherNotes])]
    const recent = site.recentLists.filter((list) => list.key === 'added' || list.key === 'updated')
    return [
        `# ${plainText(SITE_NAME)}`,
        '',
        `> ${plainText(HOME.description)}`,
        '',
        forAgents(origin),
        '',
        ...section(
            'Start here',
            site.startHere.map((note) => linkLine(note.title, note.path, origin))
        ),
        ...section(
            'Note types',
            hubs.map((hub) => linkLine(hub.label, first(hub), origin, notesCount(hub.count)))
        ),
        ...section(
            'Library',
            site.library.hubs.length === 0
                ? []
                : [linkLine('Library', LIBRARY_PATH, origin, 'the movies, shows and games')]
        ),
        ...section(
            'Recent notes',
            recent.map((list) => linkLine(list.label, first(list), origin))
        )
    ].join('\n')
}
