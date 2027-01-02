import { createHash } from 'node:crypto'
import {
    AI_CATALOG_PATH,
    backlinksPath,
    canonicalPath,
    choicesOf,
    folderPath,
    foldersOf,
    FOLDERS_PATH,
    GRAPH_PATH,
    LIBRARY_PATH,
    MANIFEST_PATH,
    MCP_SERVER_CARD_PATH,
    OFFLINE_PATH,
    RECENT_PATH,
    resolverMapOf,
    SEARCH_PATH,
    SERVICE_WORKER_PATH,
    TYPES_PATH,
    type ResolverMap,
    type SiteFile,
    type SiteFiles,
    type SiteFolder,
    type SiteNote
} from '@dsebastien-website/resolver'
import { contentClassOf, NO_CLASS_LISTS, type ClassLists } from './content-class.ts'
import type { PublishedCanvas, PublishedNote, RemovedCanvas, RemovedNote } from './content-store.ts'
import type { NoteList } from './generated-pages.ts'
import { INDEXNOW_KEY_PATH } from './indexnow.ts'
import { tagIndexOf } from './list-indexes.ts'
import { LLMS_PATH } from './llms.ts'
import { SITEMAP_INDEX_PATH, sitemapGroupsOf, sitemapPath } from './sitemaps.ts'
import { STATS_PATH } from './stats.ts'

/** The Bing Webmaster Tools ownership file, kept byte for byte in `public/`. */
export const BING_SITE_AUTH_PATH = '/BingSiteAuth.xml'

/** The file of the AI Catalog (issue 23): a plain name, not under a folder that starts with a dot. */
const AI_CATALOG_FILE = '-/ai-catalog.json'

/** The file of the server card of the MCP server (issue 23). */
const MCP_SERVER_CARD_FILE = '-/mcp-server-card.json'

// The files of the build, by what they are, and the resolver map that leads
// each path of the site to one of them. A generated file lives under `-/`
// (URL-08), with a name that is plain ASCII on every system and every host.

/** 16 hexadecimal digits of the SHA-256 of a text: the name of a generated file. */
function shortHash(text: string): string {
    return createHash('sha256').update(text).digest('hex').slice(0, 16)
}

/** The id of the page of a folder, from its vault path. */
export function folderId(path: string): string {
    return shortHash(path)
}

/** The id of the "not found" page that names several notes, from their vault paths. */
export function choiceId(paths: readonly string[]): string {
    return shortHash(paths.join('\n'))
}

/**
 * The files of the build for these published notes.
 *
 * @param llmsIndexes the paths of the indexes for agents under `/-/llms/` (issue 10)
 */
export function siteFilesOf(
    notes: readonly PublishedNote[],
    llmsIndexes: readonly string[] = [],
    canvases: readonly PublishedCanvas[] = []
): SiteFiles {
    const byPath = new Map(notes.map((note) => [note.vaultPath, note]))
    // A canvas is read as the note of its address (`<path>.canvas.md`, D21).
    const canvasFiles = new Map(canvases.map((canvas) => [canvas.resolverPath, canvas.file]))
    const canvasMarkdownFiles = new Map(
        canvases.map((canvas) => [canvas.resolverPath, canvas.markdownFile])
    )
    const canvasIds = new Map(canvases.map((canvas) => [canvas.resolverPath, canvas.id]))
    const noteOf = (path: string): PublishedNote => {
        const note = byPath.get(path)
        if (note === undefined) {
            throw new Error(`"${path}" is not a published note`)
        }
        return note
    }
    return {
        home: 'index.html',
        notFound: '404.html',
        gone: '410.html',
        robots: 'robots.txt',
        icon: 'favicon.ico',
        root: rootFilesOf(notes, canvases),
        generated: {
            ...Object.fromEntries(
                llmsIndexes.map((path) => [path, { file: path.slice(1), type: 'text' as const }])
            ),
            // The files of the PWA (issue 109).
            [SERVICE_WORKER_PATH]: { file: SERVICE_WORKER_PATH.slice(1), type: 'worker' },
            [MANIFEST_PATH]: { file: MANIFEST_PATH.slice(1), type: 'manifest' },
            [MCP_SERVER_CARD_PATH]: { file: MCP_SERVER_CARD_FILE, type: 'server-card' }
        },
        // A note keeps its address before a canvas (D21).
        page: (path) => byPath.get(path)?.file ?? canvasFiles.get(path) ?? noteOf(path).file,
        markdown: (path) =>
            byPath.get(path)?.markdownFile ??
            canvasMarkdownFiles.get(path) ??
            noteOf(path).markdownFile,
        // The file of a canvas to download (issue 189).
        canvasFile: (path) => {
            const id = canvasIds.get(path)
            if (id === undefined) {
                throw new Error(`"${path}" is not a published canvas`)
            }
            return canvasFileOf(id)
        },
        folder: (path) => `-/folder/${folderId(path)}.html`,
        homeMarkdown: HOME_MARKDOWN_FILE,
        choice: (paths) => `-/choice/${choiceId(paths)}.html`
    }
}

/** The file of a canvas to download (JSON Canvas 1.0, issue 189), from the identity of the canvas. */
export function canvasFileOf(id: string): string {
    return `-/canvas-file/${id}.canvas`
}

/**
 * The other files at the root of the site: the sitemaps and the IndexNow key
 * file (issue 54), `llms.txt` (issue 10), the Bing ownership file `BingSiteAuth.xml` and the
 * AI Catalog under `/.well-known/` (issue 23). The sitemaps hold the canvases
 * with a page too (issue 173).
 */
export function rootFilesOf(
    notes: readonly PublishedNote[],
    canvases: readonly PublishedCanvas[] = []
): Record<string, SiteFile> {
    const files: Record<string, SiteFile> = {
        [SITEMAP_INDEX_PATH]: { file: SITEMAP_INDEX_PATH.slice(1), type: 'xml' },
        [INDEXNOW_KEY_PATH]: { file: INDEXNOW_KEY_PATH.slice(1), type: 'text' },
        [LLMS_PATH]: { file: LLMS_PATH.slice(1), type: 'text' },
        [BING_SITE_AUTH_PATH]: { file: BING_SITE_AUTH_PATH.slice(1), type: 'xml' },
        [AI_CATALOG_PATH]: { file: AI_CATALOG_FILE, type: 'ai-catalog' }
    }
    // A canvas has no note type: it is in the group of the notes with no type (issue 173).
    const types = [...notes.map((note) => note.noteType?.name), ...canvases.map(() => undefined)]
    for (const group of sitemapGroupsOf(types)) {
        files[sitemapPath(group)] = { file: sitemapPath(group).slice(1), type: 'xml' }
    }
    return files
}

/** The site notes of the resolver: the vault path and the aliases of each published note. */
function siteNotesOf(
    notes: readonly PublishedNote[],
    classLists: ClassLists = NO_CLASS_LISTS
): SiteNote[] {
    return notes.map((note) => ({
        path: note.vaultPath,
        aliases: note.aliases,
        formerPaths: note.formerPaths,
        // The content of other people and the text that is all rights
        // reserved say `ai-train=no` (R179, R182).
        contentClass: contentClassOf(note.noteType?.name, classLists)
    }))
}

/** The file of the page with every backlink of a note, from the identity of the note. */
export function backlinksFile(id: string): string {
    return `-/backlinks/${id}.html`
}

/**
 * The name of the file of a page of a list, without `.html`: the canonical
 * name of a note type (`movies`), a hash of a tag, which can hold any
 * letter, or a recent list (`added`, `added.movies`: a type name starts with
 * a letter); then the number of a later page after a dot (`movies.2`).
 */
export function listPageId(list: Pick<NoteList, 'kind' | 'key'>, page: number): string {
    const name = list.kind === 'tag' ? shortHash(list.key) : list.key.replace('/', '.')
    return page === 1 ? name : `${name}.${String(page)}`
}

/** The file of a page of a list, relative to the output of the build. */
export function listPageFile(list: Pick<NoteList, 'kind' | 'key'>, page: number): string {
    const folder = { type: 'types', tag: 'tags', other: 'other', recent: 'recent' }[list.kind]
    return `-/${folder}/${listPageId(list, page)}.html`
}

/**
 * The file of the Markdown form of the home page (issue 215): the one
 * generated page with a Markdown form (decision of the author).
 */
export const HOME_MARKDOWN_FILE = '-/home.md'

/** The file of the library. */
export const LIBRARY_FILE = '-/library.html'

/** The file of the search page. */
export const SEARCH_FILE = '-/search.html'

/** The file of the offline page (issue 109). */
export const OFFLINE_FILE = '-/offline.html'

/** The file of the global graph (issue 52). */
export const GRAPH_FILE = '-/graph.html'

/** The file of the folder tree (issue 205). */
export const FOLDERS_FILE = '-/folders.html'

/** The file of the type index (issue 236). */
export const TYPES_FILE = '-/types.html'

/** The file of the recent page (issue 236). */
export const RECENT_FILE = '-/recent.html'

/** The file of the stats page (issue 58), in a build whose content store has stats. */
export const STATS_PAGE_FILE = '-/stats.html'

/**
 * The file of a page of the tag index (issue 236): `-/tags.html` for
 * `/-/tags`, `-/tags/letter/<letter>.html` for the page of another letter.
 */
export function tagIndexFile(path: string): string {
    return `${path.slice(1)}.html`
}

/**
 * The resolver map of the site of these published notes.
 *
 * @param withBacklinksPage the notes that have a page with every backlink
 * @param lists the type hubs and the tag pages, which give the pages of the tag index too
 * @param llmsIndexes the paths of the indexes for agents (issue 10)
 * @param canvases the published and the unpublished canvases (issue 165)
 * @param stats true when the build has stats: the stats page (issue 58)
 * @param classLists the note types of the content of other people (R179) and of the text that is all rights reserved (R182)
 */
export function resolverMapFor(
    notes: readonly PublishedNote[],
    withBacklinksPage: readonly PublishedNote[] = [],
    lists: readonly NoteList[] = [],
    removed: readonly RemovedNote[] = [],
    llmsIndexes: readonly string[] = [],
    canvases: {
        readonly published: readonly PublishedCanvas[]
        readonly removed: readonly RemovedCanvas[]
    } = { published: [], removed: [] },
    stats = false,
    classLists: ClassLists = NO_CLASS_LISTS
): ResolverMap {
    const attachments: Record<string, string> = {}
    for (const note of [...notes, ...canvases.published]) {
        for (const file of note.attachments) {
            attachments[file.url] = file.key
        }
    }
    const generated: Record<string, string> = {}
    for (const note of withBacklinksPage) {
        generated[backlinksPath(note.id)] = backlinksFile(note.id)
    }
    generated[LIBRARY_PATH] = LIBRARY_FILE
    generated[SEARCH_PATH] = SEARCH_FILE
    generated[GRAPH_PATH] = GRAPH_FILE
    generated[FOLDERS_PATH] = FOLDERS_FILE
    generated[OFFLINE_PATH] = OFFLINE_FILE
    // The parents of the lists (issue 236).
    generated[TYPES_PATH] = TYPES_FILE
    generated[RECENT_PATH] = RECENT_FILE
    if (stats) {
        generated[STATS_PATH] = STATS_PAGE_FILE
    }
    for (const page of tagIndexOf(lists).pages) {
        generated[page.path] = tagIndexFile(page.path)
    }
    for (const list of lists) {
        for (const page of list.pages) {
            generated[page.path] = listPageFile(list, page.number)
        }
    }
    return resolverMapOf(
        siteNotesOf(notes, classLists),
        siteFilesOf(notes, llmsIndexes, canvases.published),
        attachments,
        generated,
        [
            ...removed.map((note) => ({
                path: note.vaultPath,
                aliases: note.aliases,
                formerPaths: note.formerPaths
            })),
            ...canvases.removed.map((canvas) => ({
                path: canvas.resolverPath,
                aliases: [],
                formerPaths: canvas.formerPaths
            }))
        ],
        canvases.published.map((canvas) => ({
            path: canvas.resolverPath,
            aliases: [],
            formerPaths: canvas.formerPaths
        }))
    )
}

/** The folders that get a generated list: the folders without a published folder note (URL-16). */
export function listedFoldersOf(notes: readonly PublishedNote[]): SiteFolder[] {
    return foldersOf(siteNotesOf(notes)).filter((folder) => folder.note === undefined)
}

/**
 * The published canvases of each folder, by the vault path of the folder:
 * the canvases whose file sits directly in it, not in a folder inside it, in
 * their order. The list of a folder (issue 173) and the page of a folder note
 * (issue 241) read it. The root is `''`.
 */
export function canvasesByFolder<T extends { readonly vaultPath: string }>(
    canvases: readonly T[]
): Map<string, T[]> {
    const byFolder = new Map<string, T[]>()
    for (const canvas of canvases) {
        const folder = canvas.vaultPath.slice(0, Math.max(0, canvas.vaultPath.lastIndexOf('/')))
        byFolder.set(folder, [...(byFolder.get(folder) ?? []), canvas])
    }
    return byFolder
}

/**
 * The published canvases that the page of each published folder note lists
 * under its text (issue 241), by the vault path of the folder note: the
 * canvases of its folder (`canvasesByFolder()`). A folder note whose folder
 * holds no published canvas is not in the map.
 */
export function folderNoteCanvasesOf<T extends { readonly vaultPath: string }>(
    notes: readonly PublishedNote[],
    canvases: readonly T[]
): Map<string, T[]> {
    const byFolder = canvasesByFolder(canvases)
    const shown = new Map<string, T[]>()
    for (const folder of foldersOf(siteNotesOf(notes))) {
        const inside = byFolder.get(folder.path)
        if (folder.note !== undefined && inside !== undefined) {
            shown.set(folder.note, inside)
        }
    }
    return shown
}

/** The lists of several notes that one file name or one alias names. */
export function choiceListsOf(notes: readonly PublishedNote[]): string[][] {
    return choicesOf(siteNotesOf(notes))
}

/** The link of a folder in a list: its folder note when it has one, else its own list. */
export function folderLinkOf(folder: SiteFolder): string {
    return folder.note === undefined ? folderPath(folder.path) : canonicalPath(folder.note)
}
