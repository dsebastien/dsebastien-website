import { SEARCH_PATH, type ResolverMap } from '@dsebastien-website/resolver'
import { createHash } from 'node:crypto'
import { appendFile } from 'node:fs/promises'
import { getCollection } from 'astro:content'
import { storeCatalog } from './ads/build-catalog.ts'
import type { Product } from './ads/catalog.ts'
import { adProductsOf } from './ads/matching.ts'
import { backlinkList, BACKLINKS_ON_PAGE, type ShownBacklink } from './backlink-list.ts'
import {
    readClassLists,
    readCleanedNote,
    readPrivateProperties,
    readPublicNote,
    readHomeTopics,
    readStartHere,
    readNoindexFolders,
    readPublication,
    readStoredCanvas,
    type PublishedCanvas,
    type PublishedNote,
    type RemovedCanvas,
    type RemovedNote
} from './content-store.ts'
import { isCloudBuild, releaseOfBuild } from './build-environment.ts'
import { nextInCollectionFrom } from './collections.ts'
import { contentClassOf, type ContentClass } from './content-class.ts'
import { noteDescription, uniqueDescriptions, writtenDescription } from './descriptions.ts'
import {
    generatedTexts,
    HOME,
    libraryOf,
    otherNotesOf,
    tagListsOf,
    typeHubsOf,
    type ListedNote,
    type NoteList
} from './generated-pages.ts'
import {
    homeTopicsOf,
    MAPS_OF_CONTENT,
    newestDay,
    startHereNotes,
    type HomeTopic,
    type SiteStats,
    type StartHereNote
} from './home.ts'
import {
    canvasHubOf,
    recentIndexOf,
    refuseTagsThatTakeLetterPaths,
    tagIndexOf,
    typeIndexOf,
    type RecentIndex,
    type TagIndex,
    type TypeIndex
} from './list-indexes.ts'
import {
    byTitle,
    isSystemTag,
    refuseTagsThatTakePagePaths,
    tagsOfNote,
    writtenTagsOfNote
} from './lists.ts'
import { llmsIndexesOf, type LlmsLink, type LlmsNote, type LlmsSite } from './llms.ts'
import { noteHeader, type NoteHeader, type NoteTypeBadge } from './note-header.ts'
import { listedDescriptionOf, partOfFrom } from './note-lead.ts'
import { brokenNoteLines, NoteProperties } from './note-properties.ts'
import type { BrokenNote } from './note-properties.ts'
import { uniqueTitles } from './page-titles.ts'
import { withLinkedAttachments } from './private-properties.ts'
import { propertyLinksOf } from './properties.ts'
import { linkPathsOf } from '../../plugin/src/publishing/links.ts'
import { compareEachCodePoint as compareCodePoints } from '../../plugin/src/publishing/order.ts'
import {
    isInNoindexFolder,
    signalsOf,
    unusedNoindexFolders,
    unusedNoindexWarning,
    type NoteSignals
} from './noindex.ts'
import {
    postFrom,
    postPropertiesOf,
    type PostProperties
} from '../../plugin/src/publishing/originals.ts'
import { lastUpdateOf, recentListsOf } from './recent.ts'
import { RelatedNotes, STUB_WORDS, type NextNote } from './related.ts'
import { sitemapEntriesOf, type SitemapEntry } from './sitemaps.ts'
import { buildVaultStats, STATS_PATH } from './stats.ts'
import { buildPreviews } from './link-previews/build-previews.ts'
import type { LinkPreview, PreviewTarget } from './link-previews/previews.ts'
import {
    CANVAS_LABEL,
    canvasDescription,
    canvasFormsOf,
    canvasLastUpdate,
    canvasLinksOf,
    type CanvasForms
} from './canvas/canvas-pages.ts'
import { markdownProcessor } from './rendering/markup.ts'
import { SitePages, type NoteCard, type SiteNote, type SitePagesOptions } from './rendering/page.ts'
import { hrefOfAddress } from './site-checks.ts'
import { folderNoteCanvasesOf, resolverMapFor } from './site-files.ts'
import { RANDOM_WORDS } from './random-note.ts'
import { titleIndexOf, type TitleIndex } from './search/titles.ts'
import { folderFilesOf, folderTreeOf, type FolderFiles } from './folders/folder-tree.ts'
import { graphDataOf, graphDataText } from './graph/graph-data.ts'
import { graphFactsOf } from './graph/graph-facts.ts'
import { graphHashOf, type GraphData } from './graph/graph-format.ts'
import { graphLinksOf, type NeighborWay } from './graph/neighbors.ts'
import { typeFamilyOf, type TypeFamily } from './type-labels.ts'

// The published notes of one build, read one time: the manifest, the cleaned
// notes with their properties and the markup that Astro keeps, the pages of the build with their
// link index (BUILD-05, MOD-06), and what several pages ask about a note (its
// title band, its backlinks), and the lists of the generated pages: the type
// hubs, the tag pages and the library (issue 49, R61). The titles and the
// descriptions of all pages are computed together, so that no two indexable
// pages share one (IDX-04; a description that is still shared is a warning,
// R102). The note pages, the generated pages and the resolver map all read
// this one object.

/** A related note of a note page, as the page shows it (PAGE-10, R116). */
export interface ShownRelated {
    /** The canonical path of its page on this site. */
    readonly path: string
    /** Its title, as the lists and the backlinks show it. */
    readonly title: string
    readonly type?: NoteTypeBadge | undefined
    readonly signal: NextNote['signal']
    /** The short label of the reason why it is there. */
    readonly why: string
}

/** The related notes of a note page (R213, R214): "Read next", when there is one, then the list. */
export interface ShownRelatedNotes {
    readonly next?: ShownRelated
    readonly list: readonly ShownRelated[]
}

/** A map of content that "Part of" names (PAGE-09). */
export interface ShownMap {
    /** The canonical path of its page on this site. */
    readonly path: string
    readonly title: string
}

/** The note types that "Read next" never names: they lead to notes, they are not one to read (R213). */
const NEVER_NEXT: ReadonlySet<string> = new Set([MAPS_OF_CONTENT, 'folder-notes'])

/** The published notes of a build. */
export interface PublishedSite {
    /** The published notes, in the order of their paths. */
    readonly notes: readonly PublishedNote[]
    /**
     * The notes that the author unpublished, in the order of their paths: the
     * resolver map gives their addresses the gone page (410, R64). Nothing else
     * of the site reads them.
     */
    readonly removed: readonly RemovedNote[]
    /** The published canvases, in the order of their paths (issue 165). */
    readonly canvases: readonly PublishedCanvas[]
    /** The canvases that the author unpublished: the resolver map gives their addresses the gone page. */
    readonly removedCanvases: readonly RemovedCanvas[]
    /** The cleaned note of a published note, without the private properties of this build (issue 6). */
    cleanedNoteOf(vaultPath: string): Promise<string>
    /** The HTML of the board and the list of a published canvas (issue 165). */
    canvasPageOf(vaultPath: string): Promise<string>
    /** The Markdown form of a published canvas (issue 172), made in the same step as its page. */
    canvasMarkdownOf(vaultPath: string): Promise<string>
    /** The file of a published canvas to download, JSON Canvas 1.0 (issue 189), made in the same step as its page. */
    canvasFileOf(vaultPath: string): Promise<string>
    /**
     * True when the page of a published canvas says noindex: a canvas in a
     * noindex folder (R103, issue 173). It has no properties and no
     * original, so nothing else makes it noindex.
     */
    canvasNoindex(vaultPath: string): boolean
    /** The pages of the notes, and the link index of the build. */
    readonly pages: SitePages
    /** The properties of a published note. */
    propertiesOf(vaultPath: string): Readonly<Record<string, unknown>>
    /**
     * The content class of a published note (AI-02, R179): its header block
     * and its license line follow it (issue 274). A canvas is own text.
     */
    contentClassOf(vaultPath: string): ContentClass
    /**
     * The title band of a published note: its display title, its type badge
     * and its dates. When two pages share a title, the fallback of the title
     * is its `title`, and its `heading` stays the display title (issue 94).
     */
    headerOf(vaultPath: string): NoteHeader
    /** The title of the page of a published note: the display title, the type word and the site name. */
    titleOf(vaultPath: string): string
    /** The description of the page of a published note (IDX-05). */
    descriptionOf(vaultPath: string): string
    /**
     * The signals of a published note for search engines: its noindex, the
     * post on the main site that its canonical link names (IDX-11), and
     * whether the sitemaps list it (IDX-14, R85).
     */
    signalsOf(vaultPath: string): NoteSignals
    /** The type hub of each note type, by the plural label of the type (NAV-03). */
    readonly typeHubs: readonly NoteList[]
    /** The page of each tag, in the order of the code points of the tags (NAV-04). */
    readonly tagLists: readonly NoteList[]
    /** The library: the type hubs of the media types. */
    readonly library: ReturnType<typeof libraryOf>
    /** The list of the notes with no note type, when the site has such notes: their crawl path. */
    readonly otherNotes: NoteList | undefined
    /** The recent lists: `added`, `updated`, then the filter of each note type of each (NAV-05, R62). */
    readonly recentLists: readonly NoteList[]
    /** The hub of the canvases with a page (issue 236), when the site has one: a type hub at `/-/types/canvas`. */
    readonly canvasHub: NoteList | undefined
    /**
     * The published canvases that the page of a published folder note lists
     * under its text (issue 241): the canvases whose file sits directly in its
     * folder, in the order of their paths, as the list of a folder picks them
     * (`canvasesByFolder()`). None for any other note.
     */
    folderCanvasesOf(vaultPath: string): readonly ListedNote[]
    /** The parents of the lists (issue 236): the type index, the tag index and the recent page. */
    readonly typeIndex: TypeIndex
    readonly tagIndex: TagIndex
    readonly recentIndex: RecentIndex
    /**
     * The entry points by topic of the home page: the tags that the author
     * chose (R153), else the most linked maps of content (R62).
     */
    readonly topics: readonly HomeTopic[]
    /** The "start here" notes of the home page (R212): none without the list of the author. */
    readonly startHere: readonly StartHereNote[]
    /** What the stats line of the home page counts (R62). */
    readonly stats: SiteStats
    /** The title index of the search: the display titles and the aliases of the notes (SRCH-02, R63). */
    readonly titleIndex: TitleIndex
    /**
     * The canonical paths of the notes that the random note can open (SRCH-05,
     * R219), in code point order: RANDOM_WORDS words or more of their own, and
     * not noindex for any reason (R85, R90, R103).
     */
    randomPaths(): string[]
    /** The backlinks of a published note, in the order of a page (R59). */
    backlinksOf(vaultPath: string): readonly ShownBacklink[]
    /**
     * "Read next" and the related notes of a published note, strongest first
     * (PAGE-10, R116, R213): the list leaves out the note of "Read next" and
     * the maps of "Part of". "Read next" is the next note of the collection of
     * the note, when it has one (PAGE-11, R214).
     */
    relatedOf(vaultPath: string): ShownRelatedNotes
    /** The maps of content that "Part of" names for a published note (PAGE-09, R213). */
    partOf(vaultPath: string): readonly ShownMap[]
    /** The notes with more backlinks than a note page holds: each has a page with all of them. */
    notesWithBacklinksPage(): readonly PublishedNote[]
    /** The products of the ad at the end of a published note, from the store catalog: none for no ad (AD-01). */
    adOf(vaultPath: string): readonly Product[]
    /** The products of the store catalog of the build: none when the build has no catalog (BUILD-06). */
    readonly products: readonly Product[]
    /** The entries of each sitemap file, by group (IDX-30, issue 54). */
    readonly sitemaps: ReadonlyMap<string, readonly SitemapEntry[]>
    /** What `/llms.txt` and the indexes for agents name (AGENT-04, issue 10, R110). */
    readonly llms: LlmsSite
    /** The paths of the indexes for agents, in the order of `llms.indexes`: the resolver map names them. */
    readonly llmsIndexPaths: readonly string[]
    /**
     * The neighbors of a published note in its local graph (PAGE-06, issue
     * 52): the published notes that it links to and that link to it, from A
     * to Z by their titles.
     */
    neighborsOf(vaultPath: string): readonly GraphNeighbor[]
    /** The data of the global graph (GRAPH-01, issue 52), made at its first question. */
    graph(): { readonly data: GraphData; readonly text: string }
    /** The text of the facts of the graph (issue 23), for the MCP server of the site. */
    graphFacts(): string
    /** The data of the folder tree (NAV-15, issue 205), made at its first question. */
    folderTree(): FolderFiles
}

/** A neighbor of a note in its local graph. */
export interface GraphNeighbor {
    readonly title: string
    /** The canonical path of its page. */
    readonly href: string
    /** The family of its note type (R112). */
    readonly family: TypeFamily
    /** The singular label of its note type, when it has one. */
    readonly type?: string | undefined
    /** The way of the links between the two notes. */
    readonly way: NeighborWay
    /** Its own number of neighbors: the size of its node (R122). */
    readonly degree: number
}

async function read(): Promise<PublishedSite> {
    const entries = new Map((await getCollection('notes')).map((entry) => [entry.id, entry]))
    const publication = await readPublication()
    const { removed, canvases, removedCanvases, importRun } = publication
    // The store catalog, read one time per build (BUILD-06, CAT-01).
    const catalog = await storeCatalog()
    const published = publication.notes
    // The noindex folders of the configuration (R103). A folder that covers no
    // published note does nothing: a typo would else go unseen.
    const noindexFolders = await readNoindexFolders()
    // The topics of the home page that the author chose (R153).
    const homeTopics = await readHomeTopics()
    // The "start here" notes of the home page that the author chose (R212).
    const startHere = await readStartHere()
    // The lists of the content classes (R179, R182, issue 274).
    const classLists = await readClassLists()
    // The private properties (R217, R218), read one time for all the notes.
    const privateProperties = await readPrivateProperties()
    const cleanedNoteOf = (vaultPath: string): Promise<string> =>
        readCleanedNote(vaultPath, privateProperties)
    // The stats page exists only when the content store has stats (issue 58).
    const withStats = (await buildVaultStats()) !== undefined
    for (const unused of unusedNoindexFolders(noindexFolders, [
        ...published.map((note) => note.vaultPath),
        ...canvases.map((canvas) => canvas.vaultPath)
    ])) {
        if (!warnedFolders.has(unused.folder)) {
            warnedFolders.add(unused.folder)
            console.warn(`[noindex-folders] ${unusedNoindexWarning(unused, isCloudBuild())}`)
        }
    }
    // The properties of each note, read from its cleaned note with every date
    // as the text of the vault (`note-properties.ts`), not from the collection.
    // A note keeps its properties while its digest and the list of the private
    // properties do not change (issues 93 and 6).
    // Each read of a cleaned note also keeps what its post on the main site
    // reads of its properties (issue 55), and the link paths of a note that had
    // private properties (issue 6).
    const properties = await keptProperties.read(
        published.map((note) => {
            const digest = entries.get(note.vaultPath)?.digest
            return { vaultPath: note.vaultPath, ...(digest === undefined ? {} : { digest }) }
        }),
        async (vaultPath) => {
            const { text, hadPrivate } = await readPublicNote(vaultPath, privateProperties)
            keptPosts.set(vaultPath, postPropertiesOf(text))
            if (hadPrivate) keptLinkPaths.set(vaultPath, new Set(linkPathsOf(text)))
            else keptLinkPaths.delete(vaultPath)
            return text
        },
        privateProperties
    )
    // A note whose properties cannot be read is left out: its page goes
    // offline until it is fixed, and the rest of the site is built (issue 224).
    const broken = new Set(keptProperties.broken.map((one) => one.vaultPath))
    await reportBrokenNotes(keptProperties.broken)
    // The manifest lists the attachments of every property: one that only a
    // private property links is no attachment of the note on the site (issue 6).
    const notes = published
        .filter((note) => !broken.has(note.vaultPath))
        .map((note) => withLinkedAttachments(note, keptLinkPaths.get(note.vaultPath)))
    const byPath = new Map(notes.map((note) => [note.vaultPath, note]))
    // The notes that also exist on the main site, by the rule of the tool (issue 55).
    const onMainSite = new Set(
        notes
            .filter(
                (note) => postFrom(keptPosts.get(note.vaultPath) ?? NO_POST, note.noteType).inScope
            )
            .map((note) => note.vaultPath)
    )
    // The resolver map of this build, for the raw links of the notes to an
    // address of the site (issue 98). It is made from the first lists, before
    // the page step runs: the titles of the notes do not change its paths.
    const made: { map?: ResolverMap } = {}
    const addressOf = (address: string): string | undefined => {
        if (made.map === undefined) {
            throw new Error('a raw link of a note was resolved before the resolver map was made')
        }
        return hrefOfAddress(address, made.map)
    }
    // The previews of the cards (CARD-06, CARD-09), read after the page step
    // has the markup and before it makes a page; the note cards read the
    // title bands of their notes, made before any page too (CARD-03).
    const shown: {
        previewOf?: (target: PreviewTarget) => LinkPreview | undefined
        headers?: ReadonlyMap<string, NoteHeader>
    } = {}
    const noteCardOf = (vaultPath: string): NoteCard | undefined => {
        const header = shown.headers?.get(vaultPath)
        if (header === undefined) return undefined
        const description = writtenDescription(properties.get(vaultPath) ?? {})
        return { title: header.heading, ...(description === undefined ? {} : { description }) }
    }
    const siteNotes: SiteNote[] = notes.map((note) => {
        const entry = entries.get(note.vaultPath)
        if (entry === undefined) {
            throw new Error(`the content store has no cleaned note for "${note.vaultPath}"`)
        }
        if (entry.rendered === undefined) {
            throw new Error(`the note "${note.vaultPath}" has no markup`)
        }
        // The pages of this build (BUILD-05): the markup of each note, which
        // Astro keeps between two builds, with its links and its embeds in
        // the state of this build.
        return {
            vaultPath: note.vaultPath,
            path: note.path,
            markup: entry.rendered.html,
            links: new Map(note.links.map((link) => [link.link, link.path])),
            files: new Map(note.attachments.map((file) => [file.link, file])),
            propertyLinks: propertyLinksOf(properties.get(note.vaultPath) ?? {})
        }
    })
    // The boards of the canvases for their embeds in a note (issue 166),
    // made with the pages of the canvases before the first note page.
    const boards = new Map<string, string>()
    const pageOptions: SitePagesOptions = {
        addressOf,
        previewOf: (target) => shown.previewOf?.(target),
        noteCardOf,
        canvasOf: canvasLinksOf(canvases, (vaultPath) => boards.get(vaultPath))
    }
    const pages = new SitePages(siteNotes, pageOptions)
    shown.previewOf = await buildPreviews(pages.cardTargets())
    // The signals of each note for search engines (IDX-11 to IDX-14, R85, R103).
    const signalsOfNote = (note: PublishedNote): NoteSignals =>
        signalsOf(
            note,
            properties.get(note.vaultPath) ?? {},
            onMainSite.has(note.vaultPath),
            isInNoindexFolder(note.vaultPath, noindexFolders)
        )
    const noteOf = (vaultPath: string): PublishedNote => {
        const note = byPath.get(vaultPath)
        if (note === undefined) {
            throw new Error(`the note "${vaultPath}" is not published`)
        }
        return note
    }
    // The title band of each note, then the titles of all pages together.
    const raw = new Map<string, NoteHeader>()
    for (const note of notes) {
        const heading = pages.heading(note.vaultPath)
        raw.set(
            note.vaultPath,
            noteHeader({
                fileName: note.title,
                ...(note.noteType === undefined ? {} : { noteType: note.noteType }),
                properties: properties.get(note.vaultPath) ?? {},
                ...(heading === undefined ? {} : { firstHeading: heading.text }),
                firstPublished: note.firstPublished,
                lastPublished: note.lastPublished
            })
        )
    }
    // A canvas in a noindex folder says noindex (R103, issue 173).
    const noindexCanvases = new Set(
        canvases
            .filter((canvas) => isInNoindexFolder(canvas.vaultPath, noindexFolders))
            .map((canvas) => canvas.vaultPath)
    )
    const listed = (note: PublishedNote, title: string): ListedNote => {
        const header = raw.get(note.vaultPath)
        const description = listedDescriptionOf(properties.get(note.vaultPath) ?? {}, title)
        return {
            vaultPath: note.vaultPath,
            path: note.path,
            title,
            type: header?.type,
            ...(description === undefined ? {} : { description }),
            backlinks: pages.backlinks(note.vaultPath).length
        }
    }
    // The lists hold the titles of the notes, which do not change the titles of the lists.
    const listsOf = (titleOf: (note: PublishedNote) => string) => {
        const tagged = notes.map((note) => {
            const markup = entries.get(note.vaultPath)?.rendered?.html ?? ''
            const tags = tagsOfNote(properties.get(note.vaultPath)?.['tags'], markup)
            return { note: listed(note, titleOf(note)), tags }
        })
        const typeHubs = typeHubsOf(tagged.map((item) => item.note))
        // The canvases with a page (issue 173, D20): in the recent lists with
        // a badge and in their own hub (issue 236), in no type hub, tag page
        // or list of the notes with no type.
        const canvasSources = canvases.map((canvas) => ({
            note: {
                vaultPath: canvas.vaultPath,
                path: canvas.path,
                title: canvas.title,
                canvas: true as const
            },
            firstPublished: canvas.firstPublished,
            lastPublished: canvas.lastPublished,
            created: undefined,
            updated: undefined
        }))
        const canvasNotes: ListedNote[] = canvasSources.map((source) => source.note)
        return {
            typeHubs,
            canvasHub: canvasHubOf(canvasNotes, typeHubs),
            otherNotes: otherNotesOf(tagged.map((item) => item.note)),
            tagLists: tagListsOf(tagged),
            recentLists: recentListsOf(
                [
                    ...tagged.map(({ note }, index) => {
                        const published = notes[index]
                        const noteProperties = properties.get(note.vaultPath) ?? {}
                        return {
                            note,
                            firstPublished: published?.firstPublished ?? '',
                            lastPublished: published?.lastPublished ?? '',
                            created: noteProperties['created'],
                            updated: noteProperties['updated']
                        }
                    }),
                    ...canvasSources
                ],
                { importRun, labels: new Map(typeHubs.map((hub) => [hub.key, hub.label])) }
            )
        }
    }
    const draft = listsOf((note) => raw.get(note.vaultPath)?.title ?? note.title)
    refuseTagsThatTakePagePaths(draft.tagLists.map((list) => list.key))
    refuseTagsThatTakeLetterPaths(draft.tagLists.map((list) => list.key))
    const draftLists = [
        ...draft.typeHubs,
        ...(draft.canvasHub === undefined ? [] : [draft.canvasHub]),
        ...(draft.otherNotes === undefined ? [] : [draft.otherNotes]),
        ...draft.tagLists,
        ...draft.recentLists
    ]
    const taken = generatedTexts(draftLists, [
        typeIndexOf(draftLists),
        ...tagIndexOf(draft.tagLists).pages,
        recentIndexOf(draft.recentLists)
    ])
    // The indexes for agents (issue 10, R110): every published note with a
    // page, noindex or not (R85, R103, IDX-14), by the note type of its title
    // band, as the type hubs group them, with the post that its canonical
    // link names (IDX-11).
    const llmsNotesOf = (
        entry: (note: PublishedNote) => Pick<LlmsNote, 'title' | 'description' | 'updated'>
    ): LlmsNote[] =>
        notes.map((note) => ({
            vaultPath: note.vaultPath,
            type: raw.get(note.vaultPath)?.type,
            original: signalsOfNote(note).original,
            ...entry(note)
        }))
    const llmsIndexPaths = llmsIndexesOf(
        llmsNotesOf(() => ({ title: '', description: '' })),
        new Map()
    ).map((index) => index.path)
    made.map = resolverMapFor(
        notes,
        notes.filter((note) => pages.backlinks(note.vaultPath).length > BACKLINKS_ON_PAGE),
        draftLists,
        removed,
        llmsIndexPaths,
        { published: canvases, removed: removedCanvases },
        withStats
    )
    const titles = uniqueTitles(
        notes.map((note) => {
            const header = raw.get(note.vaultPath)
            return {
                key: note.vaultPath,
                title: header?.title ?? note.title,
                fallback: header?.bareName ?? note.title,
                typeWord: header?.type?.one
            }
        }),
        taken.titles
    )
    const headers = new Map<string, NoteHeader>()
    for (const [vaultPath, header] of raw) {
        headers.set(vaultPath, { ...header, title: titles.get(vaultPath)?.title ?? header.title })
    }
    shown.headers = headers
    // The pages and the Markdown forms of the canvases (issues 165 and 172),
    // made in one step before the first note page, which can embed a board.
    const canvasForms: Map<string, CanvasForms> =
        canvases.length === 0
            ? new Map<string, CanvasForms>()
            : await markdownProcessor()
                  .createRenderer({ syntaxHighlight: false })
                  .then((renderer) =>
                      canvasFormsOf({
                          canvases,
                          notes,
                          siteNotes,
                          options: pageOptions,
                          readStored: readStoredCanvas,
                          readNote: cleanedNoteOf,
                          markup: async (text) => (await renderer.render(text)).code,
                          // The link cards of a video (issue 169) read the previews as the notes do.
                          previews: buildPreviews
                      })
                  )
    for (const [vaultPath, forms] of canvasForms) boards.set(vaultPath, forms.embed)
    const descriptions = uniqueDescriptions(
        notes.map((note) => {
            const header = headers.get(note.vaultPath)
            const title = header?.title ?? note.title
            return {
                key: note.vaultPath,
                title,
                description: noteDescription({
                    title,
                    typeLabel: header?.type?.one,
                    media: header?.type?.media,
                    properties: properties.get(note.vaultPath) ?? {},
                    html: pages.page(note.vaultPath).html
                })
            }
        }),
        taken.descriptions
    )
    const lists = listsOf((note) => headers.get(note.vaultPath)?.title ?? note.title)
    // The date of the last update of a note (IDX-32, R85): the sitemaps and the indexes for agents.
    const lastmodOf = (note: PublishedNote): string | undefined =>
        lastUpdateOf({
            lastPublished: note.lastPublished,
            updated: properties.get(note.vaultPath)?.['updated']
        })
    const library = libraryOf(lists.typeHubs)
    const typeIndex = typeIndexOf([
        ...lists.typeHubs,
        ...(lists.canvasHub === undefined ? [] : [lists.canvasHub])
    ])
    const tagIndex = tagIndexOf(lists.tagLists)
    const recentIndex = recentIndexOf(lists.recentLists)
    const llmsIndexes = llmsIndexesOf(
        llmsNotesOf((note) => ({
            title: headers.get(note.vaultPath)?.title ?? note.title,
            description: descriptions.get(note.vaultPath) ?? '',
            updated: lastmodOf(note)?.slice(0, 'YYYY-MM-DD'.length)
        })),
        new Map(lists.typeHubs.map((hub) => [hub.key, hub.label]))
    )
    if (llmsIndexes.map((index) => index.path).join('\n') !== llmsIndexPaths.join('\n')) {
        throw new Error('the indexes for agents do not have the paths of the resolver map')
    }
    const firstPageOf = (list: NoteList | undefined): LlmsLink[] => {
        const page = list?.pages[0]
        return list === undefined || page === undefined
            ? []
            : [{ title: list.label, path: page.path, description: page.description }]
    }
    const llms: LlmsSite = {
        summary: HOME.description,
        entryPoints: [
            {
                title: 'Home',
                path: '/',
                description: 'The home page: the entry points by topic and the newest notes.'
            },
            {
                title: 'Search',
                path: SEARCH_PATH,
                description:
                    'Search the titles and the text of the notes. A query in the address starts a search: `/-/search?q=<words>`.'
            },
            { title: 'Library', path: library.path, description: library.description },
            ...['added', 'updated'].flatMap((key) =>
                firstPageOf(
                    lists.recentLists.find((list) => list.kind === 'recent' && list.key === key)
                )
            )
        ],
        typeHubs: lists.typeHubs.filter((hub) => hub.indexed).flatMap(firstPageOf),
        indexes: llmsIndexes,
        // Each canvas with a page, by its Markdown form (issue 172, D20): a
        // noindex page too, as for a note.
        canvases: canvases.map((canvas) => ({
            title: canvas.title,
            vaultPath: canvas.resolverPath,
            description: canvasDescription(canvas.title),
            updated: canvas.lastPublished.slice(0, 'YYYY-MM-DD'.length)
        }))
    }
    const headerOf = (vaultPath: string): NoteHeader => {
        noteOf(vaultPath)
        const header = headers.get(vaultPath)
        if (header === undefined) {
            throw new Error(`the note "${vaultPath}" has no title band`)
        }
        return header
    }
    // The link index as the graph reads it (issue 52): every link of one
    // published note to another, read one time.
    const graphLinks = graphLinksOf(
        notes.map((note) => note.vaultPath),
        (vaultPath) => pages.backlinks(vaultPath).map((backlink) => backlink.vaultPath)
    )
    let graph: { data: GraphData; text: string } | undefined
    const graphOf = (): { data: GraphData; text: string } => {
        if (graph !== undefined) return graph
        const data = graphDataOf(
            notes.map((note) => {
                const header = headers.get(note.vaultPath)
                return {
                    vaultPath: note.vaultPath,
                    path: note.path,
                    title: header?.title ?? note.title,
                    type: header?.type
                }
            }),
            graphLinks.links
        )
        graph = { data, text: graphDataText(data) }
        return graph
    }
    // The tags come from the tag pages and the days from the indexes for
    // agents, which list every canvas too: the facts hold nothing that a page
    // does not show (issue 23).
    const graphFacts = (): string => {
        const { data, text } = graphOf()
        const tagsOf = new Map<string, string[]>(notes.map((note) => [note.vaultPath, []]))
        for (const list of lists.tagLists) {
            for (const { vaultPath } of list.pages.flatMap((page) => page.notes)) {
                tagsOf.get(vaultPath)?.push(list.key)
            }
        }
        return JSON.stringify(
            graphFactsOf({
                data,
                hash: graphHashOf(createHash('sha256').update(text).digest('hex')),
                release: releaseOfBuild(),
                notes: notes.map((note) => ({
                    vaultPath: note.vaultPath,
                    path: note.path,
                    tags: tagsOf.get(note.vaultPath) ?? [],
                    updated: lastmodOf(note)
                })),
                links: graphLinks.links,
                canvases: canvases.map((canvas) => ({
                    title: canvas.title,
                    path: canvas.path,
                    updated: canvasLastUpdate(canvas)
                }))
            })
        )
    }
    let folderTree: FolderFiles | undefined
    const folderTreeOfSite = (): FolderFiles => {
        if (folderTree !== undefined) return folderTree
        const data = folderTreeOf(
            notes.map((note) => ({
                vaultPath: note.vaultPath,
                path: note.path,
                title: headers.get(note.vaultPath)?.title ?? note.title
            }))
        )
        folderTree = folderFilesOf(data)
        return folderTree
    }
    const neighborsOf = (vaultPath: string): GraphNeighbor[] =>
        byTitle(
            graphLinks.neighborsOf(vaultPath).map((neighbor) => {
                const header = headerOf(neighbor.vaultPath)
                return {
                    vaultPath: neighbor.vaultPath,
                    title: header.title,
                    href: noteOf(neighbor.vaultPath).path,
                    family:
                        header.type === undefined
                            ? ('others' as const)
                            : typeFamilyOf(header.type.name),
                    type: header.type?.one,
                    way: neighbor.way,
                    degree: graphLinks.degreeOf(neighbor.vaultPath)
                }
            })
        ).map(({ vaultPath: _, ...neighbor }) => neighbor)
    // Not kept: almost every list is read one time, by the page of its note.
    const backlinksOf = (vaultPath: string): readonly ShownBacklink[] =>
        backlinkList(pages.backlinks(vaultPath), (path) => {
            const header = headerOf(path)
            return { title: header.title, updated: header.updated.datetime, type: header.type }
        })
    // The maps of content of each note (PAGE-09, R213), read one time, at the
    // first page that asks. They compare the display titles: the title of a
    // list has a fallback when a note and its map share one.
    const typeOf = (vaultPath: string): string => headerOf(vaultPath).type?.name ?? ''
    const displayTitleOf = (vaultPath: string): string => headerOf(vaultPath).heading
    let mapsOf: ReturnType<typeof partOfFrom> | undefined
    const partOfNote = (vaultPath: string): readonly string[] => {
        mapsOf ??= partOfFrom(
            notes
                .filter((note) => typeOf(note.vaultPath) === MAPS_OF_CONTENT)
                .map((note) => ({
                    vaultPath: note.vaultPath,
                    title: displayTitleOf(note.vaultPath),
                    links: pages.textLinks(note.vaultPath)
                }))
        )
        return mapsOf({ vaultPath, title: displayTitleOf(vaultPath) })
    }
    // The related notes (PAGE-10, R116): the link index of the build, the tags
    // of each note but the tags of the system, and the words of its own text.
    // The indexes are made one time, at the first page that asks, and the
    // list of a note at its page.
    const makeRelated = (): RelatedNotes => {
        const linksOf = new Map<string, string[]>(notes.map((note) => [note.vaultPath, []]))
        for (const note of notes) {
            for (const backlink of pages.backlinks(note.vaultPath)) {
                linksOf.get(backlink.vaultPath)?.push(note.vaultPath)
            }
        }
        return new RelatedNotes(
            notes.map((note) => {
                const markup = entries.get(note.vaultPath)?.rendered?.html ?? ''
                const property = properties.get(note.vaultPath)?.['tags']
                const tags = tagsOfNote(property, markup)
                for (const tag of [...tags.keys()]) {
                    if (isSystemTag(tag)) tags.delete(tag)
                }
                return {
                    vaultPath: note.vaultPath,
                    links: linksOf.get(note.vaultPath) ?? [],
                    tags,
                    writtenTags: writtenTagsOfNote(property, markup),
                    words: pages.ownWords(note.vaultPath, STUB_WORDS),
                    mayBeNext: !NEVER_NEXT.has(typeOf(note.vaultPath))
                }
            })
        )
    }
    let related: RelatedNotes | undefined
    // The collections (PAGE-11, R214), made one time, at the first page that asks.
    const makeCollections = (): ReturnType<typeof nextInCollectionFrom> =>
        nextInCollectionFrom(
            notes.map((note) => {
                const header = headerOf(note.vaultPath)
                return {
                    vaultPath: note.vaultPath,
                    type: header.type?.name,
                    title: header.title,
                    names: [header.heading, header.bareName],
                    properties: properties.get(note.vaultPath) ?? {},
                    links: new Map(note.links.map((link) => [link.link, link.path])),
                    textLinks: () => pages.textLinks(note.vaultPath)
                }
            })
        )
    let nextInCollection: ReturnType<typeof nextInCollectionFrom> | undefined
    const shownRelated = (item: NextNote): ShownRelated => {
        const header = headerOf(item.vaultPath)
        return {
            path: noteOf(item.vaultPath).path,
            title: header.title,
            type: header.type,
            signal: item.signal,
            why: item.why
        }
    }
    const relatedOf = (vaultPath: string): ShownRelatedNotes => {
        nextInCollection ??= makeCollections()
        const { next, related: list } = (related ??= makeRelated()).forPage(
            vaultPath,
            partOfNote(vaultPath),
            nextInCollection(vaultPath)
        )
        return {
            ...(next === undefined ? {} : { next: shownRelated(next) }),
            list: list.map(shownRelated)
        }
    }
    const folderCanvases = folderNoteCanvasesOf(
        notes,
        canvases.map((canvas): ListedNote => ({
            vaultPath: canvas.vaultPath,
            path: canvas.path,
            title: canvas.title,
            canvas: true
        }))
    )
    const formsOf = (vaultPath: string): CanvasForms => {
        const forms = canvasForms.get(vaultPath)
        if (forms === undefined) {
            throw new Error(`"${vaultPath}" is not a published canvas`)
        }
        return forms
    }
    return {
        notes,
        removed,
        canvases,
        removedCanvases,
        canvasPageOf: (vaultPath) => Promise.resolve(formsOf(vaultPath).html),
        cleanedNoteOf,
        canvasMarkdownOf: (vaultPath) => Promise.resolve(formsOf(vaultPath).markdown),
        canvasFileOf: (vaultPath) => Promise.resolve(formsOf(vaultPath).file),
        canvasNoindex: (vaultPath) => noindexCanvases.has(vaultPath),
        pages,
        propertiesOf: (vaultPath) => {
            noteOf(vaultPath)
            return properties.get(vaultPath) ?? {}
        },
        contentClassOf: (vaultPath) => contentClassOf(noteOf(vaultPath).noteType?.name, classLists),
        headerOf,
        titleOf: (vaultPath) => {
            noteOf(vaultPath)
            return titles.get(vaultPath)?.full ?? vaultPath
        },
        descriptionOf: (vaultPath) => {
            noteOf(vaultPath)
            return descriptions.get(vaultPath) ?? ''
        },
        signalsOf: (vaultPath) => signalsOfNote(noteOf(vaultPath)),
        typeHubs: lists.typeHubs,
        tagLists: lists.tagLists,
        library: libraryOf(lists.typeHubs),
        otherNotes: lists.otherNotes,
        recentLists: lists.recentLists,
        canvasHub: lists.canvasHub,
        folderCanvasesOf: (vaultPath) => {
            noteOf(vaultPath)
            return folderCanvases.get(vaultPath) ?? []
        },
        typeIndex,
        tagIndex,
        recentIndex,
        startHere: startHereNotes(startHere, (vaultPath) => {
            const note = notes.find((one) => one.vaultPath === vaultPath)
            const header = headers.get(vaultPath)
            return note === undefined
                ? undefined
                : {
                      path: note.path,
                      title: header?.title ?? note.title,
                      type: header?.type?.one,
                      description: writtenDescription(properties.get(vaultPath) ?? {})
                  }
        }),
        topics: homeTopicsOf(
            homeTopics,
            lists.tagLists,
            notes.map((note) => ({
                note: listed(note, headers.get(note.vaultPath)?.title ?? note.title),
                backlinks: pages.backlinks(note.vaultPath).length
            })),
            // The names of the maps of content, for the words of the tiles (R219).
            notes
                .filter((note) => note.noteType?.name === MAPS_OF_CONTENT)
                .map((note) => headers.get(note.vaultPath)?.bareName ?? note.title)
        ),
        stats: {
            notes: notes.length,
            types: lists.typeHubs.length,
            tags: lists.tagLists.filter((list) => !isSystemTag(list.key)).length,
            // The newest day of "added" and "updated": a run that only adds notes is an update too.
            // The line counts notes: a canvas (issue 173) does not move it.
            lastUpdate: newestDay(
                lists.recentLists
                    .filter((list) => list.key === 'added' || list.key === 'updated')
                    .map(
                        (list) =>
                            list.pages[0]?.notes.find((note) => note.canvas !== true)?.date
                                ?.datetime
                    )
            )
        },
        titleIndex: titleIndexOf([
            ...notes.map((note) => {
                const header = headers.get(note.vaultPath)
                const title = header?.title ?? note.title
                return {
                    path: note.path,
                    title,
                    aliases: note.aliases,
                    type: header?.type?.one ?? '',
                    description: listedDescriptionOf(properties.get(note.vaultPath) ?? {}, title)
                }
            }),
            // A canvas with a page by its file name, with the label "Canvas"
            // in place of a note type (issue 173, D18).
            ...canvases.map((canvas) => ({
                path: canvas.path,
                title: canvas.title,
                aliases: [],
                type: CANVAS_LABEL
            }))
        ]),
        randomPaths: () =>
            notes
                .filter(
                    (note) =>
                        !signalsOfNote(note).noindex &&
                        pages.ownWords(note.vaultPath, RANDOM_WORDS) >= RANDOM_WORDS
                )
                .map((note) => note.path)
                .sort(compareCodePoints),
        backlinksOf,
        relatedOf,
        partOf: (vaultPath) =>
            partOfNote(vaultPath).map((path) => ({
                path: noteOf(path).path,
                title: headerOf(path).title
            })),
        notesWithBacklinksPage: () =>
            notes.filter((note) => pages.backlinks(note.vaultPath).length > BACKLINKS_ON_PAGE),
        products: catalog,
        adOf: (vaultPath) => {
            const note = noteOf(vaultPath)
            const noteProperties = properties.get(vaultPath) ?? {}
            return adProductsOf(
                {
                    vaultPath,
                    fileName: (vaultPath.split('/').pop() ?? '').replace(/\.md$/iu, ''),
                    ...(note.noteType === undefined ? {} : { noteType: note.noteType.name }),
                    tags: noteProperties['tags'],
                    topics: noteProperties['topics']
                },
                catalog
            )
        },
        sitemaps: sitemapEntriesOf({
            notes: [
                ...notes.map((note) => ({
                    path: note.path,
                    noteType: note.noteType?.name,
                    indexable: signalsOfNote(note).inSitemaps,
                    lastmod: lastmodOf(note)
                })),
                // A canvas with a page, in the group of the notes with no type
                // (issue 173, D20), unless it is in a noindex folder (R103).
                ...canvases.map((canvas) => ({
                    path: canvas.path,
                    noteType: undefined,
                    indexable: !noindexCanvases.has(canvas.vaultPath),
                    lastmod: canvasLastUpdate(canvas)
                }))
            ],
            lists: [
                ...lists.typeHubs,
                ...(lists.canvasHub === undefined ? [] : [lists.canvasHub]),
                ...(lists.otherNotes === undefined ? [] : [lists.otherNotes]),
                ...lists.tagLists,
                ...lists.recentLists
            ],
            library,
            pages: [
                typeIndex,
                ...tagIndex.pages,
                recentIndex,
                // The stats page is indexed (IDX-22), in a build with stats (issue 58).
                ...(withStats ? [{ path: STATS_PATH, indexed: true }] : [])
            ]
        }),
        llms,
        llmsIndexPaths,
        neighborsOf: (vaultPath) => {
            noteOf(vaultPath)
            return neighborsOf(vaultPath)
        },
        graph: graphOf,
        graphFacts,
        folderTree: folderTreeOfSite
    }
}

let site: Promise<PublishedSite> | undefined

/** The properties of the notes, kept while their cleaned notes do not change. */
const keptProperties = new NoteProperties()
/** What the post on the main site of each note read of its properties, kept with them (issue 55). */
const keptPosts = new Map<string, PostProperties>()
/** The link paths of the public text of each note that had private properties, kept with them (issue 6). */
const keptLinkPaths = new Map<string, ReadonlySet<string>>()
/** The noindex folders that the build already warned about: the dev server reads the site at each question. */
const warnedFolders = new Set<string>()
/** The notes whose properties cannot be read that the build already named: the dev server reads the site at each question. */
const warnedBroken = new Set<string>()

/**
 * Names each note whose page the build left out (issue 224): one line in the
 * output of the build, and one plain line in the file that
 * `BROKEN_NOTES_REPORT` names, which a deployment puts in its report. In a
 * build at Cloudflare, one line with their count.
 */
async function reportBrokenNotes(broken: readonly BrokenNote[]): Promise<void> {
    const file = process.env['BROKEN_NOTES_REPORT']
    const fresh = broken.filter(
        ({ vaultPath, reason }) => !warnedBroken.has(`${vaultPath}\n${reason}`)
    )
    for (const { vaultPath, reason } of fresh) {
        warnedBroken.add(`${vaultPath}\n${reason}`)
    }
    for (const { output, report } of brokenNoteLines(fresh, isCloudBuild())) {
        console.warn(`[broken-notes] ${output}`)
        if (file !== undefined && file !== '') {
            await appendFile(file, `${report}\n`)
        }
    }
}

/** A note with no property of a post. */
const NO_POST: PostProperties = { ghostNamed: false }

/**
 * The published notes of this build. A build reads them one time; the dev
 * server makes them at each question, because a note can change under it,
 * but it reads again only the properties of a note whose file changed.
 */
export function publishedSite(): Promise<PublishedSite> {
    if (import.meta.env.DEV) {
        return read()
    }
    site ??= read()
    return site
}
