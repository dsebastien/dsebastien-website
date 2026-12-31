import { readdir, readFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
    attachmentPath,
    canonicalPath,
    REDIRECT_LIST_FILE,
    redirectListFrom,
    type FormerPath,
    type RedirectList
} from '@dsebastien-website/resolver'
import {
    CONFIGURATION_FILE,
    ConfigurationError,
    DEFAULT_PRIVATE_PROPERTIES,
    parseConfiguration,
    type Configuration
} from '../../plugin/src/publishing/configuration.ts'
import { isCanvasPath } from '../../plugin/src/publishing/links.ts'
import { isNoteType, type NoteType } from '../../plugin/src/publishing/note-types.ts'
import { comparisonForm, MAIN_SITE_ORIGIN } from '../../plugin/src/publishing/originals.ts'
import type { ClassLists } from './content-class.ts'
import { publicTextOf } from './private-properties.ts'

// The content store as the build reads it (BUILD-01 of the spec). The build
// never reads the vault: the content store holds the cleaned notes and the
// manifest, and nothing else is published. It also holds the redirect list
// (`redirects.json`, issue 44), which only the resolver map uses, and the
// configuration of the publishing tool, of which the build reads only the
// noindex folders (`noindexFolders`, R103), the home topics (`homeTopics`,
// R153), the note types of the content of other people
// (`thirdPartyNoteTypes`, R179), the note types that are all rights reserved
// (`allRightsReservedNoteTypes`, R182) and the private properties
// (`privateProperties`, R218). The last file is the one of the home page
// (`home.json`, R212), with its "start here" notes.
//
// The variable CONTENT_STORE names the folder of a copy of the content store.
// Without it the site has no note, which is the state of the public CI: the
// content store is private (BUILD-11).

/** The folder of the content store, or `undefined` when the build has none. */
export function contentStoreFolder(): string | undefined {
    const folder = process.env['CONTENT_STORE']
    return folder === undefined || folder === '' ? undefined : resolve(folder)
}

/** The folder of the cleaned notes in a content store. */
export function notesFolder(): string {
    const store = contentStoreFolder()
    if (store === undefined) {
        throw new Error('the build has no content store')
    }
    return join(store, 'notes')
}

/** A published note, as the manifest names it. */
export interface PublishedNote {
    /** The identity of the note in the manifest. */
    id: string
    /** The vault path of the note. */
    vaultPath: string
    /** The path part of the canonical URL of the note. */
    path: string
    /** The file of the page of the note, relative to the output of the build. */
    file: string
    /** The file of the Markdown of the note, relative to the output of the build (URL-10). */
    markdownFile: string
    /** The aliases of the note that get a URL. */
    aliases: string[]
    /** The vault paths that the note had before it moved: each answers 301 to the note (URL-21, R66), with the time of its move (R82). */
    formerPaths: FormerPath[]
    /** The title of the page. A first version: the file name of the note. */
    title: string
    /** The time of the first publication of the note, in UTC (`2031-03-14T07:30:00Z`). */
    firstPublished: string
    /** The time of the last publication that changed the note, in UTC. */
    lastPublished: string
    /** The links of the note that lead to a note: the link path as the note writes it, and the vault path of its target. */
    links: { link: string; path: string }[]
    /** The links of the note that lead to an attachment, with the hashed URL of the file and the size of an image. */
    attachments: PublishedAttachment[]
    /** The note type of the note, as the Starter Kit gave it at the publication (decision R61). */
    noteType?: NoteType
    /**
     * The post on the main site that the tool verified as the original of
     * the note at its last publication (PUB-100, IDX-12).
     */
    original?: string
}

/**
 * A published canvas, as the manifest names it (R129, issue 165). Its page
 * has the address of its vault path with `.canvas` (D21): the address that a
 * note `<vault path>.md` would have, so the resolver reads it as that note
 * (`resolverPath`), and its Markdown form the Markdown path of that note
 * (issue 172). It has no aliases and no note type.
 */
export interface PublishedCanvas {
    /** The identity of the canvas in the manifest. */
    id: string
    /** The vault path of the canvas: its name ends in `.canvas`. */
    vaultPath: string
    /** The vault path that the resolver reads: the vault path with `.md`. */
    resolverPath: string
    /** The path part of the canonical URL of its page. */
    path: string
    /** The file of its page, relative to the output of the build. */
    file: string
    /** The file of its Markdown form, relative to the output of the build (issue 172). */
    markdownFile: string
    /** The vault paths that the canvas had before it moved, with `.md`, for the resolver. */
    formerPaths: FormerPath[]
    /** The name of the canvas: its file name without `.canvas`. */
    title: string
    firstPublished: string
    lastPublished: string
    /** The links of its text cards to notes. */
    links: { link: string; path: string }[]
    /** The links of its text cards and its file cards to attachments. */
    attachments: PublishedAttachment[]
}

/** A canvas that the author unpublished: its addresses answer 410. */
export interface RemovedCanvas {
    /** The vault path of the canvas with `.md`, as the resolver reads it. */
    readonly resolverPath: string
    readonly formerPaths: readonly FormerPath[]
}

/** A link of a published note to an attachment. */
export interface PublishedAttachment {
    /** The link path as the note writes it. */
    link: string
    /** The key of the file in the attachment storage. */
    key: string
    /** The hashed URL of the file. */
    url: string
    /** The name of the file. */
    name: string
    width?: number
    height?: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** True when the value is a list of texts. */
function isTextList(value: unknown): value is string[] {
    return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

/** True when the value is the list `links` of a manifest entry. */
function isLinkList(value: unknown): value is { link: string; path: string }[] {
    return (
        Array.isArray(value) &&
        value.every(
            (item) =>
                isRecord(item) &&
                typeof item['link'] === 'string' &&
                typeof item['path'] === 'string'
        )
    )
}

/** True when the value is the list `attachments` of a manifest entry, as the build reads it. */
function isAttachmentList(
    value: unknown
): value is { link: string; path: string; hash: string; width?: number; height?: number }[] {
    const isSize = (size: unknown): boolean =>
        size === undefined || (typeof size === 'number' && Number.isSafeInteger(size) && size > 0)
    return (
        Array.isArray(value) &&
        value.every(
            (item) =>
                isRecord(item) &&
                typeof item['link'] === 'string' &&
                typeof item['path'] === 'string' &&
                typeof item['hash'] === 'string' &&
                ATTACHMENT_HASH.test(item['hash']) &&
                isSize(item['width']) &&
                isSize(item['height'])
        )
    )
}

/** The form of the hash of an attachment. Its digits name a file of the attachment storage. */
const ATTACHMENT_HASH = /^sha256:[0-9a-f]{64}$/

/**
 * True when the value is the `original` of an entry, as the build reads it:
 * a time of the check and a post URL of the main site in its comparison form.
 * The canonical link of the page names that URL, so a URL of another host
 * stops the build.
 */
function isOriginal(value: unknown): value is { checked: string; url: string } {
    return (
        isRecord(value) &&
        isTime(value['checked']) &&
        typeof value['url'] === 'string' &&
        value['url'].startsWith(`${MAIN_SITE_ORIGIN}/`) &&
        comparisonForm(value['url']) === value['url']
    )
}

/** The form of a time of the manifest: UTC, to the second (canonical form, rule 9). */
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/

/** True when the value is a time of the manifest. */
function isTime(value: unknown): value is string {
    return typeof value === 'string' && TIME.test(value)
}

/**
 * True when the value is a former path of the manifest: a vault path of a note
 * with the time of its move (R82), or a text alone, with no time (an entry
 * written before R82).
 */
function isFormerPath(value: unknown): value is FormerPath {
    if (typeof value === 'string') {
        return isFormerPathText(value)
    }
    return (
        isRecord(value) &&
        Object.keys(value).length === 2 &&
        typeof value['path'] === 'string' &&
        isFormerPathText(value['path']) &&
        isTime(value['time'])
    )
}

/** A copy of a list of former paths. */
function formerPathsCopy(formers: readonly FormerPath[]): FormerPath[] {
    return formers.map((former) =>
        typeof former === 'string' ? former : { path: former.path, time: former.time }
    )
}

/**
 * True when the text is the vault path of a note: relative, with `/`, no empty
 * part, no `.` and no `..` part, and the end `.md`. A former path becomes an
 * address of the site.
 */
function isFormerPathText(value: string): boolean {
    const parts = value.split('/')
    return (
        value.endsWith('.md') &&
        !value.includes('\\') &&
        parts.every((part) => part !== '' && part !== '.' && part !== '..')
    )
}

/**
 * True when the value is the path of the entry of a canvas: a text whose name
 * ends in `.canvas`, in small letters, as the tool writes it (R129).
 */
function isCanvasEntryPath(value: unknown): boolean {
    return typeof value === 'string' && value.endsWith('.canvas')
}

/**
 * True when the value is a former path of the entry of a canvas: a vault
 * path that ends in `.canvas`, with the time of its move, or a text alone.
 */
function isCanvasFormerPath(value: unknown): value is FormerPath {
    const text = isRecord(value) ? value['path'] : value
    return (
        typeof text === 'string' &&
        isCanvasEntryPath(text) &&
        isFormerPath(isRecord(value) ? { ...value, path: `${text}.md` } : `${text}.md`)
    )
}

/** A former path of a canvas as the resolver reads it: with `.md`. */
function resolverFormerPath(former: FormerPath): FormerPath {
    return typeof former === 'string'
        ? `${former}.md`
        : { path: `${former.path}.md`, time: former.time }
}

/** The attachments of an entry as the build reads them, without a canvas (issue 160). */
function attachmentsOf(
    items: readonly { link: string; path: string; hash: string; width?: number; height?: number }[]
): PublishedAttachment[] {
    return items
        .filter((item) => !isCanvasPath(item.path))
        .map((item) => ({
            link: item.link,
            key: item.hash.slice('sha256:'.length),
            url: attachmentPath(item.hash, item.path),
            name: item.path.slice(item.path.lastIndexOf('/') + 1),
            ...(item.width === undefined || item.height === undefined
                ? {}
                : { width: item.width, height: item.height })
        }))
}

/** The form of the identity of a note. It becomes the name of a file of the site. */
const NOTE_ID = /^[0-9a-f]{16}$/

/**
 * Reads the published notes from the manifest, in the order of their paths.
 *
 * It throws, and so stops the build, when the content store cannot be
 * trusted: the folder that the variable names does not exist, a file of the
 * manifest is not an entry, or two entries have the same path.
 *
 * @param store the folder of the copy of the content store: by default the
 * one that the variable names. The deployment gives its own.
 */
export async function readPublishedNotes(
    store: string | undefined = contentStoreFolder()
): Promise<PublishedNote[]> {
    return (await readManifest(store)).notes
}

/** A note that the author unpublished: its entry stays, and its addresses answer 410 (URL-27, decision R64). */
export interface RemovedNote {
    /** The vault path of the note. */
    readonly vaultPath: string
    /** The aliases of the note that had a URL. */
    readonly aliases: readonly string[]
    /** The vault paths that the note had before it moved: they are gone too (R64, R66). */
    readonly formerPaths: readonly FormerPath[]
}

/**
 * The run of the first publication of the content store (decision R62): the
 * earliest `firstPublished` of every entry of the manifest, also of an entry
 * that is no longer published. The notes of that run keep the `created` and
 * `updated` properties of the vault in the recent lists. `undefined` without
 * a publication. A forced removal deletes an entry (R64): when every entry
 * of the first run leaves, the import run moves to a later run.
 */
export async function readImportRun(): Promise<string | undefined> {
    return (await readPublication()).importRun
}

/** The published notes and the import run, from one read of the manifest. */
export async function readPublication(): Promise<{
    notes: PublishedNote[]
    removed: RemovedNote[]
    canvases: PublishedCanvas[]
    removedCanvases: RemovedCanvas[]
    importRun: string | undefined
}> {
    const { notes, removed, canvases, removedCanvases, firstRuns } = await readManifest()
    // A time of the manifest is ASCII in one form, so its text order is its time order.
    return {
        notes,
        removed,
        canvases,
        removedCanvases,
        importRun: [...firstRuns].sort((one, two) => (one < two ? -1 : 1))[0]
    }
}

/**
 * The published canvases of the content store, in the order of their paths
 * (issue 165): the deployment uploads the attachments of their cards.
 */
export async function readPublishedCanvases(
    store: string | undefined = contentStoreFolder()
): Promise<PublishedCanvas[]> {
    return (await readManifest(store)).canvases
}

/** The published notes, the unpublished notes and the first publication of every entry of the manifest. */
async function readManifest(store: string | undefined = contentStoreFolder()): Promise<Manifest> {
    const none: Manifest = {
        notes: [],
        removed: [],
        canvases: [],
        removedCanvases: [],
        firstRuns: new Set()
    }
    if (store === undefined) {
        return none
    }
    try {
        if (!(await stat(store)).isDirectory()) {
            throw new Error('not a folder')
        }
    } catch {
        throw new Error(`the content store is not a folder: "${store}"`)
    }
    let files: string[]
    try {
        files = await readdir(join(store, 'manifest'))
    } catch {
        // A content store with no publication yet has no manifest.
        return none
    }
    const texts: { file: string; text: string }[] = []
    for (const file of files.filter((name) => name.endsWith('.json')).sort()) {
        texts.push({ file, text: await readFile(join(store, 'manifest', file), 'utf8') })
    }
    return manifestOf(texts)
}

/**
 * The published notes of a manifest whose files have these names and texts:
 * the reader of the build. A deployment reads the manifest of an older
 * revision with it too (issue 120). It throws as `readPublishedNotes()`.
 */
export function publishedNotesOf(
    files: readonly { readonly file: string; readonly text: string }[]
): PublishedNote[] {
    return manifestOf(files).notes
}

/** The published canvases of a manifest whose files have these names and texts (issue 165). */
export function publishedCanvasesOf(
    files: readonly { readonly file: string; readonly text: string }[]
): PublishedCanvas[] {
    return manifestOf(files).canvases
}

/** The entries of a manifest, as the build reads them. */
interface Manifest {
    notes: PublishedNote[]
    removed: RemovedNote[]
    canvases: PublishedCanvas[]
    removedCanvases: RemovedCanvas[]
    firstRuns: Set<string>
}

/**
 * The entry of a canvas (R129, issue 165): its path ends in `.canvas`, and
 * it has no aliases, no note type and no original. The build reads the keys
 * that its page uses as strictly as the keys of a note, and no other key: a
 * key that a later tool adds stops no build (forward only, as R82 was). The
 * first publication of a canvas is no import run: the recent lists hold
 * notes only (issue 173).
 */
function canvasOf(entry: Record<string, unknown>, file: string): PublishedCanvas | RemovedCanvas {
    const vaultPath = entry['path']
    const formerPaths = entry['formerPaths'] ?? []
    if (
        typeof vaultPath !== 'string' ||
        !Array.isArray(formerPaths) ||
        !formerPaths.every(isCanvasFormerPath) ||
        (entry['state'] !== 'published' && entry['state'] !== 'unpublished')
    ) {
        throw new Error(`manifest/${file} is not a manifest entry`)
    }
    const resolverPath = `${vaultPath}.md`
    const formers = formerPathsCopy(formerPaths).map(resolverFormerPath)
    if (entry['state'] === 'unpublished') {
        return { resolverPath, formerPaths: formers }
    }
    if (
        typeof entry['id'] !== 'string' ||
        !NOTE_ID.test(entry['id']) ||
        !isLinkList(entry['links']) ||
        !isTime(entry['firstPublished']) ||
        !isTime(entry['lastPublished']) ||
        !isAttachmentList(entry['attachments'])
    ) {
        throw new Error(`manifest/${file} is not a manifest entry`)
    }
    return {
        id: entry['id'],
        vaultPath,
        resolverPath,
        path: canonicalPath(resolverPath),
        file: `-/canvas/${entry['id']}.html`,
        markdownFile: `-/md/${entry['id']}.md`,
        formerPaths: formers,
        title: (vaultPath.split('/').at(-1) ?? vaultPath).slice(0, -'.canvas'.length),
        firstPublished: entry['firstPublished'],
        lastPublished: entry['lastPublished'],
        links: entry['links'].map((item) => ({ link: item.link, path: item.path })),
        attachments: attachmentsOf(entry['attachments'])
    }
}

/** The identities of the canvases whose address a note keeps, already said in the output of this build. */
const saidCanvases = new Set<string>()

/**
 * A published canvas keeps its page only when no published note has its
 * address (issue 165, D21): a note `X.canvas.md` keeps the address of the
 * canvas `X.canvas`, and the canvas has no page while the note exists. The
 * tool holds such a canvas; a store of another state can still hold both.
 * The build says so in one line, with the identity of the canvas only.
 */
function withoutNoteAddress(
    notes: ReadonlyMap<string, PublishedNote>
): (canvas: PublishedCanvas) => boolean {
    return (canvas) => {
        if (!notes.has(canvas.resolverPath)) return true
        if (!saidCanvases.has(canvas.id)) {
            saidCanvases.add(canvas.id)
            console.warn(
                `[canvas] the canvas ${canvas.id} has the address of a published note: the note keeps it, and the canvas has no page`
            )
        }
        return false
    }
}

/** The entries of the manifest files with these names (`<id>.json`) and texts. */
function manifestOf(files: readonly { readonly file: string; readonly text: string }[]): Manifest {
    const firstRuns = new Set<string>()
    const notes = new Map<string, PublishedNote>()
    const removed = new Map<string, RemovedNote>()
    const canvases = new Map<string, PublishedCanvas>()
    const removedCanvases = new Map<string, RemovedCanvas>()
    const ordered = files
        .filter(({ file }) => file.endsWith('.json'))
        .sort((one, two) => (one.file < two.file ? -1 : one.file > two.file ? 1 : 0))
    for (const { file, text } of ordered) {
        const entry: unknown = JSON.parse(text)
        // The entry of a canvas (R129): its path ends in `.canvas`. It is
        // read before the keys of a note: a canvas has a page and a gone
        // address (issue 165), and no other output of a note yet.
        if (isRecord(entry) && isCanvasEntryPath(entry['path'])) {
            const canvas = canvasOf(entry, file)
            const key = canvas.resolverPath
            if (canvases.has(key) || removedCanvases.has(key)) {
                throw new Error(`two entries of the manifest have the path "${key.slice(0, -3)}"`)
            }
            if ('id' in canvas) canvases.set(key, canvas)
            else removedCanvases.set(key, canvas)
            continue
        }
        if (
            !isRecord(entry) ||
            typeof entry['id'] !== 'string' ||
            !NOTE_ID.test(entry['id']) ||
            typeof entry['path'] !== 'string' ||
            !isLinkList(entry['links']) ||
            !isTextList(entry['aliases']) ||
            !Array.isArray(entry['formerPaths']) ||
            !entry['formerPaths'].every(isFormerPath) ||
            !isTime(entry['firstPublished']) ||
            !isTime(entry['lastPublished']) ||
            !isAttachmentList(entry['attachments']) ||
            (entry['noteType'] !== undefined && !isNoteType(entry['noteType'])) ||
            (entry['original'] !== undefined && !isOriginal(entry['original'])) ||
            (entry['state'] !== 'published' && entry['state'] !== 'unpublished')
        ) {
            throw new Error(`manifest/${file} is not a manifest entry`)
        }
        firstRuns.add(entry['firstPublished'])
        const vaultPath = entry['path']
        if (notes.has(vaultPath) || removed.has(vaultPath)) {
            throw new Error(`two entries of the manifest have the path "${vaultPath}"`)
        }
        if (entry['state'] === 'unpublished') {
            // An alias of a removed note answers 404, never 410: the gone
            // page confirms nothing that the note named (issue 224). An entry
            // of an older tool can still list them.
            removed.set(vaultPath, {
                vaultPath,
                aliases: [],
                formerPaths: formerPathsCopy(entry['formerPaths'])
            })
            continue
        }
        const noteType = entry['noteType']
        const original = entry['original']
        notes.set(vaultPath, {
            id: entry['id'],
            vaultPath,
            path: canonicalPath(vaultPath),
            file: `-/note/${entry['id']}.html`,
            markdownFile: `-/md/${entry['id']}.md`,
            aliases: [...entry['aliases']],
            formerPaths: formerPathsCopy(entry['formerPaths']),
            title: (vaultPath.split('/').at(-1) ?? vaultPath).replace(/\.md$/, ''),
            firstPublished: entry['firstPublished'],
            lastPublished: entry['lastPublished'],
            links: entry['links'].map((item) => ({ link: item.link, path: item.path })),
            // A canvas is no attachment (issue 160): an entry that an older
            // version of the tool wrote, or a held update, can still list
            // one. Its bytes hold the vault paths of the notes on it and the
            // text of its cards, so no output of the build names its file,
            // and a link or an embed of it is plain text (business rule 5).
            // The deployment reads the same list, so it never uploads it.
            attachments: attachmentsOf(entry['attachments']),
            ...(isNoteType(noteType) ? { noteType } : {}),
            ...(isOriginal(original) ? { original: original.url } : {})
        })
    }
    // In the order of the paths, so that two builds of one content store give
    // the same files.
    const byPath = (one: { vaultPath: string }, two: { vaultPath: string }): number =>
        one.vaultPath < two.vaultPath ? -1 : one.vaultPath > two.vaultPath ? 1 : 0
    return {
        notes: [...notes.values()].sort(byPath),
        removed: [...removed.values()].sort(byPath),
        canvases: [...canvases.values()].filter(withoutNoteAddress(notes)).sort(byPath),
        removedCanvases: [...removedCanvases.values()].sort((one, two) =>
            one.resolverPath < two.resolverPath ? -1 : one.resolverPath > two.resolverPath ? 1 : 0
        ),
        firstRuns
    }
}

/** The text of the cleaned canvas of a published canvas, as the content store holds it (issue 165). */
export async function readStoredCanvas(vaultPath: string): Promise<string> {
    const store = contentStoreFolder()
    if (store === undefined) {
        throw new Error('the build has no content store')
    }
    return await readFile(join(store, 'canvases', vaultPath), 'utf8')
}

/** The public text of a cleaned note. */
export interface PublicNote {
    readonly text: string
    /** True when private properties left the text: the lists of the manifest can still hold what they link to. */
    readonly hadPrivate: boolean
}

/**
 * The public text of the cleaned note of a published note (issue 6, R217):
 * without its private properties, which only the content store and the vault
 * hold. It is the one read of a cleaned note, so no output can get them.
 *
 * @param vaultPath the vault path of the note
 * @param privateProperties the names of the private properties
 * (`readPrivateProperties()`), read one time for all the notes
 * @throws PrivatePropertiesError when a private property cannot be taken out:
 * the page of the note is left out (`NoteProperties`)
 */
export async function readPublicNote(
    vaultPath: string,
    privateProperties: readonly string[]
): Promise<PublicNote> {
    const stored = await readFile(join(notesFolder(), vaultPath), 'utf8')
    const text = publicTextOf(stored, privateProperties)
    return { text, hadPrivate: text !== stored }
}

/** The text of the cleaned note of a published note, without its private properties (`readPublicNote()`). */
export async function readCleanedNote(
    vaultPath: string,
    privateProperties: readonly string[]
): Promise<string> {
    return (await readPublicNote(vaultPath, privateProperties)).text
}

/**
 * The redirect list of the content store (`redirects.json`, issue 44): an
 * empty list when the build has no content store or the store has no list.
 *
 * @throws when the file cannot be read as a redirect list: the build stops
 */
export async function readRedirectList(
    store: string | undefined = contentStoreFolder()
): Promise<RedirectList> {
    const empty: RedirectList = { redirects: [], gone: [], prefixes: [] }
    if (store === undefined) {
        return empty
    }
    // The build runs in Node: no API of Bun here.
    let text: string
    try {
        text = await readFile(join(store, REDIRECT_LIST_FILE), 'utf8')
    } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
            return empty
        }
        throw new Error(`${REDIRECT_LIST_FILE} of the content store cannot be read`, {
            cause: error
        })
    }
    let value: unknown
    try {
        value = JSON.parse(text)
    } catch {
        // The message of the parser can quote the file: it names only the file.
        throw new Error(`${REDIRECT_LIST_FILE} of the content store is not JSON`)
    }
    return redirectListFrom(value)
}

/**
 * The configuration of the content store, as the reader of the publishing
 * tool reads it, so the build accepts and refuses what the tool does; no
 * configuration when the build has no content store, or the store has no
 * `configuration.json`.
 *
 * @throws when the file cannot be read as a configuration: the build stops
 */
async function readConfiguration(store: string | undefined): Promise<Configuration | undefined> {
    if (store === undefined) {
        return undefined
    }
    let text: string
    try {
        text = await readFile(join(store, CONFIGURATION_FILE), 'utf8')
    } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
            return undefined
        }
        throw new Error(`${CONFIGURATION_FILE} of the content store cannot be read`, {
            cause: error
        })
    }
    try {
        return parseConfiguration(text)
    } catch (error) {
        // A build log can be public: the kind of the fault only, never an
        // entry of a list or a key (issue 162). No cause: a printed cause
        // would put the path back into the log.
        // eslint-disable-next-line preserve-caught-error -- the cause names a private path
        throw new Error(
            error instanceof ConfigurationError
                ? error.kind
                : `${CONFIGURATION_FILE} of the content store is not valid`
        )
    }
}

/**
 * The noindex folders of the configuration of the content store (R103): an
 * empty list when the build has no content store, or the store has no
 * `configuration.json` or no list.
 *
 * @throws when the file cannot be read as a configuration: the build stops
 */
export async function readNoindexFolders(
    store: string | undefined = contentStoreFolder()
): Promise<readonly string[]> {
    return (await readConfiguration(store))?.noindexFolders ?? []
}

/**
 * The home topics of the configuration of the content store (R153): the tags
 * that the home page shows as its topics, in their order. An empty list when
 * the build has no content store, or the store has no `configuration.json` or
 * no list: the home page then keeps its automatic topics.
 *
 * @throws when the file cannot be read as a configuration: the build stops
 */
export async function readHomeTopics(
    store: string | undefined = contentStoreFolder()
): Promise<readonly string[]> {
    return (await readConfiguration(store))?.homeTopics ?? []
}

/** The file of the home page in the content store (R212): written by the author, read only by the build. */
const HOME_FILE = 'home.json'

/**
 * The "start here" notes of the home page (R212, issue 297): the list
 * `startHere` of `home.json` of the content store, the vault paths of notes in
 * their order. It is no guard, so it is not in the configuration: the
 * publishing tool never reads the file. An empty list when the build has no
 * content store, or the store has no such file: the home page then has no
 * such block.
 *
 * @throws when the file is wrong: the build stops, and the message names no
 *   note, as a build log can be public
 */
export async function readStartHere(
    store: string | undefined = contentStoreFolder()
): Promise<readonly string[]> {
    if (store === undefined) {
        return []
    }
    let text: string
    try {
        text = await readFile(join(store, HOME_FILE), 'utf8')
    } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
            return []
        }
        throw new Error(`${HOME_FILE} of the content store cannot be read`, { cause: error })
    }
    let value: unknown
    try {
        value = JSON.parse(text)
    } catch {
        throw new Error(`${HOME_FILE} is not JSON`)
    }
    const list: unknown =
        typeof value === 'object' && value !== null && 'startHere' in value
            ? value.startHere
            : undefined
    if (
        !Array.isArray(list) ||
        !list.every((path: unknown): path is string => typeof path === 'string')
    ) {
        throw new Error(`${HOME_FILE}: "startHere" must be a list of notes`)
    }
    if (!list.every((path) => path.endsWith('.md'))) {
        throw new Error(`${HOME_FILE}: an entry of "startHere" is not the vault path of a note`)
    }
    if (new Set(list).size !== list.length) {
        throw new Error(`${HOME_FILE}: "startHere" names a note two times`)
    }
    return list
}

/**
 * The lists of the content classes in the configuration of the content store
 * (R179, R182): the note types of the content of other people and the note
 * types that are all rights reserved. Empty lists when the build has no
 * content store, or the store has no `configuration.json` or no list: every
 * note is then the text of the author.
 *
 * @throws when the file cannot be read as a configuration: the build stops
 */
export async function readClassLists(
    store: string | undefined = contentStoreFolder()
): Promise<ClassLists> {
    const configuration = await readConfiguration(store)
    return {
        thirdParty: configuration?.thirdPartyNoteTypes ?? [],
        allRightsReserved: configuration?.allRightsReservedNoteTypes ?? []
    }
}

/**
 * The names of the private properties in the configuration of the content
 * store (R217, R218): no output of the site shows one of them, or its value.
 * They are the ones of the start (`DEFAULT_PRIVATE_PROPERTIES`) when the
 * build has no content store, or the store has no `configuration.json` or no
 * list: only an empty list that the author made hides nothing.
 *
 * @throws when the file cannot be read as a configuration: the build stops
 */
export async function readPrivateProperties(
    store: string | undefined = contentStoreFolder()
): Promise<readonly string[]> {
    return (await readConfiguration(store))?.privateProperties ?? DEFAULT_PRIVATE_PROPERTIES
}
