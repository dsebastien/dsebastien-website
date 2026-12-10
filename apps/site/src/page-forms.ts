import { LIBRARY_PATH } from '@dsebastien-website/resolver'
import type { FolderList } from './folder-lists.ts'
import { count, HOME, type ListPage, type NoteList } from './generated-pages.ts'
import { link, LLMS_PATH, plainText } from './llms.ts'
import { SITE_NAME } from './site.ts'

// The Markdown forms of the pages that are no note (issue 215): the home
// page, the library, a page of a list (a type hub, a tag, the notes with no
// type, a recent list) and the list of a folder. A request that prefers
// Markdown gets them at the address of the page (URL-11), and the Markdown
// path of the page gives them too (`pageMarkdownPath()`). Each holds the
// title of its page and its links, with absolute addresses, and no text of a
// note. A title or a label is plain Markdown (`plainText()`): it never makes
// a link.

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

/** What every form says about the Markdown of the site, for an agent. */
function forAgents(origin: string): string {
    return `Every page of this site answers Markdown to a request whose \`Accept\` header prefers \`text/markdown\`; the Markdown of a note is also at \`${origin}/-/md/<path>.md\`. The index for agents: ${link('llms.txt', new URL(LLMS_PATH, origin).href)}`
}

/** What the home page links to. */
export interface HomeForm {
    readonly typeHubs: readonly NoteList[]
    readonly otherNotes: NoteList | undefined
    readonly recentLists: readonly NoteList[]
    readonly library: { readonly hubs: readonly NoteList[] }
}

/** The Markdown form of the home page: the site, its type hubs, the library, the recent lists and `/llms.txt`. */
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

/** The Markdown form of the library: its type hubs. */
export function libraryForm(
    library: { readonly description: string; readonly hubs: readonly NoteList[] },
    origin: string
): string {
    return [
        '# Library',
        '',
        `> ${plainText(library.description)}`,
        '',
        ...section(
            'Type hubs',
            library.hubs.map((hub) =>
                linkLine(
                    hub.label,
                    hub.pages[0]?.path ?? LIBRARY_PATH,
                    origin,
                    notesCount(hub.count)
                )
            )
        )
    ].join('\n')
}

/** The Markdown form of one page of a list: its title, its notes in their order, its other pages and its links. */
export function listForm(list: NoteList, page: ListPage, origin: string): string {
    const pages = list.pages.length
    const heading =
        pages > 1 ? `${list.label}, page ${String(page.number)} of ${String(pages)}` : list.label
    const notes = page.notes.map((note, index) => {
        const when =
            note.date === undefined
                ? ''
                : ` (${list.key.startsWith('added') ? 'added' : 'changed'} ${note.date.datetime})`
        const what = note.canvas === true ? ' (canvas)' : ''
        return `${String(page.start + index)}. ${link(note.title, new URL(note.path, origin).href)}${what}${when}`
    })
    return [
        `# ${plainText(heading)}`,
        '',
        `> ${plainText(page.description)}`,
        '',
        forAgents(origin),
        '',
        ...section('Notes', notes),
        ...section(
            'Pages',
            pages > 1
                ? list.pages.map((other) =>
                      linkLine(`Page ${String(other.number)}`, other.path, origin)
                  )
                : []
        ),
        ...section(
            list.kind === 'recent' ? 'By note type' : 'Nested tags',
            [...page.children, ...(page.number === 1 ? list.filters : [])].map((item) =>
                linkLine(item.label, item.path, origin)
            )
        )
    ].join('\n')
}

/** The Markdown form of the list of a folder: its folders and its notes. */
export function folderForm(folder: FolderList, origin: string): string {
    return [
        `# ${plainText(folder.name)}`,
        '',
        `> A folder of ${SITE_NAME}: its folders and its published notes.`,
        '',
        forAgents(origin),
        '',
        ...section(
            'Folders',
            folder.folders.map((inside) => linkLine(inside.title, inside.href, origin))
        ),
        ...section(
            'Notes',
            folder.notes.map(
                (note) =>
                    `- ${link(note.title, new URL(note.href, origin).href)}${note.canvas ? ' (canvas)' : ''}`
            )
        )
    ].join('\n')
}
