import { canvasDownloadName, SITE_ORIGIN } from '@dsebastien-website/resolver'
import type { Element, ElementContent, Root, RootContent } from 'hast'
import { fromHtml } from 'hast-util-from-html'
import { toHtml } from 'hast-util-to-html'
import { LinkIndex } from '../../../plugin/src/publishing/links.ts'
import type { PublishedCanvas, PublishedNote } from '../content-store.ts'
import type { LinkPreview, PreviewTarget } from '../link-previews/previews.ts'
import { videoOf } from '../link-previews/video.ts'
import { link, plainText } from '../llms.ts'
import { decode, encode, MARK } from '../rendering/mark.ts'
import { isOutsideText } from '../rendering/outside-text.ts'
import {
    SitePages,
    isImageName,
    type CanvasLink,
    type SiteNote,
    type SitePagesOptions
} from '../rendering/page.ts'
import { lastUpdateOf } from '../recent.ts'
import {
    readCleanedCanvas,
    shownCanvas,
    type Canvas,
    type CanvasNode,
    type FileNode,
    type LinkNode,
    type TextNode,
    withheld
} from './cleaned.ts'
import { canvasFileText } from './file.ts'
import { addressLink, canvasMarkdown } from './markdown.ts'
import { EMPTY_CARD, escaped, renderCanvas, type ShownCard } from './render.ts'

// The pages of the canvases of a build (issue 165). The build reads each
// stored cleaned canvas, filters it again on the manifest of this build (the
// second guard, D5), and gives each card to the page step as a small note
// of its own, so a link and an embed of a card go through the one resolver
// (D12): a text card is its Markdown; a card of a whole note is the name of
// the note as a link and the start of its text (D7); any other file card is
// an embed of its file (a heading or a block of a note, an image, a player,
// a link: D8, D23); a link card is a plain link (D9), and the video card of
// a note for an address of a video (issue 169, D24, CARD-09). Nothing here reads the
// vault, and a card of a note that this build does not publish is a chip.
// The same step makes the Markdown form of each canvas (issue 172, D17) from
// the same shown canvas and the same cards, so it shows what the page shows,
// and its file to download (issue 189), with no withheld card.

/** The label of a canvas where a note shows its note type: its badge in the lists, the search and the title of its page (issue 173). */
export const CANVAS_LABEL = 'Canvas'

/** The fewest characters of the start of a note on its card (D7). */
export const CARD_TEXT_LIMIT = 500

/** The characters of the start of a note that a card of this size holds: more for a large card. */
export function cardTextLimit(card: { readonly width: number; readonly height: number }): number {
    return Math.max(CARD_TEXT_LIMIT, Math.floor((card.width * card.height) / 200))
}

/** The text of a cleaned note without its properties. */
function bodyOf(source: string): string {
    const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/u.exec(source)
    return match === null ? source : source.slice(match[0].length)
}

/**
 * The start of a note for its card: its blocks while they fit the limit
 * (the first one always), without a first H1, which the card shows as its
 * title. A fenced block of code is one block.
 */
export function startOf(source: string, limit: number): { text: string; cut: boolean } {
    const blocks: string[] = []
    let current: string[] = []
    let fence: string | undefined
    for (const line of bodyOf(source).split('\n')) {
        const opener = /^\s*(```+|~~~+)/u.exec(line)?.[1]
        if (fence === undefined && opener !== undefined) fence = opener
        else if (fence !== undefined && line.trim().startsWith(fence)) fence = undefined
        if (fence === undefined && line.trim() === '' && current.length > 0) {
            blocks.push(current.join('\n'))
            current = []
        } else if (line.trim() !== '' || fence !== undefined) {
            current.push(line)
        }
    }
    if (current.length > 0) blocks.push(current.join('\n'))
    if (blocks[0] !== undefined && /^# /u.test(blocks[0]) && !blocks[0].includes('\n')) {
        blocks.shift()
    }
    const kept: string[] = []
    let size = 0
    for (const block of blocks) {
        if (kept.length > 0 && size + block.length > limit) break
        kept.push(block)
        size += block.length
    }
    return { text: kept.join('\n\n'), cut: kept.length < blocks.length }
}

/** What the build of the pages of the canvases needs. */
export interface CanvasBuild {
    readonly canvases: readonly PublishedCanvas[]
    /** The published notes of this build: the manifest that the second guard reads. */
    readonly notes: readonly PublishedNote[]
    /** The notes of the page step of the note pages, with their markup and links. */
    readonly siteNotes: readonly SiteNote[]
    readonly options?: SitePagesOptions
    /** The stored cleaned canvas of a published canvas. */
    readStored(vaultPath: string): Promise<string>
    /** The cleaned note of a published note. */
    readNote(vaultPath: string): Promise<string>
    /** The markup of a Markdown text, by the Markdown processor of the site. */
    markup(text: string): Promise<string>
    /**
     * The previews of the link cards of a video (issue 169), by the reader of
     * the previews of the notes. Without it, a video card has the previews of
     * the options only.
     */
    readonly previews?: (
        targets: readonly PreviewTarget[]
    ) => Promise<(target: PreviewTarget) => LinkPreview | undefined>
}

/**
 * True for the address of a link card that is a video card (issue 169, point
 * 15 of "The build"): a secure address from which `videoOf()`, the function
 * of the player of CARD-09, reads a video.
 */
function isVideoAddress(url: string): boolean {
    return url.startsWith('https://') && videoOf(url) !== undefined
}

/** True when the HTML of a page holds a video card with a player: the page then runs the script of the player. */
export function holdsVideoCard(html: string): boolean {
    return /<div\b[^>]*\sdata-video-id="/u.test(html)
}

function nameOf(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1)
}

function hostOf(url: string): string {
    try {
        return new URL(url).host
    } catch {
        return url
    }
}

/** The first heading of a note: its title when it is at its top. */
function firstHeading(source: string): string | undefined {
    return /^# (.+)$/mu.exec(bodyOf(source).trimStart())?.[1]?.trim()
}

/**
 * White space and the invisible format characters (a zero-width space, a
 * joiner, a mark of direction, a soft hyphen…): no text to a reader (issue 175).
 */
const INVISIBLE = /[\s\p{Cf}\p{Default_Ignorable_Code_Point}]/gu

/** True when a text shows nothing: white space and invisible format characters only. */
function isBlank(text: string): boolean {
    return text.replace(INVISIBLE, '') === ''
}

/** The elements that break a line of the plain text of a card. */
const BLOCKS = new Set([
    'address',
    'article',
    'aside',
    'blockquote',
    'details',
    'dd',
    'div',
    'dl',
    'dt',
    'figcaption',
    'figure',
    'footer',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'header',
    'hr',
    'li',
    'ol',
    'p',
    'pre',
    'section',
    'summary',
    'table',
    'tr',
    'ul'
])

/** The elements that show no text. */
const UNSEEN = new Set(['script', 'style', 'template'])

/**
 * The name of a text card in the list and on the edges (issue 175): the
 * first line of the plain text that the page shows for it, so nothing that
 * the conversion of a note drops (a comment, Meta Bind code, an inline query,
 * raw HTML outside the allow list) can be in it. An image is its `alt` text.
 * A card that shows nothing is named as an empty card.
 */
function shownName(html: string): string {
    const lines: string[] = ['']
    const add = (text: string): void => {
        lines.push(`${lines.pop() ?? ''}${text}`)
    }
    const walk = (nodes: readonly (RootContent | ElementContent)[]): void => {
        for (const node of nodes) {
            if (node.type === 'text') {
                // A text of white space between two elements is no line break.
                const [first = '', ...more] = isBlank(node.value) ? [' '] : node.value.split('\n')
                add(first)
                for (const part of more) lines.push(part)
                continue
            }
            if (node.type !== 'element') continue
            if (
                UNSEEN.has(node.tagName) ||
                node.properties['hidden'] !== undefined ||
                isOutsideText(node)
            )
                continue
            if (node.tagName === 'br') {
                lines.push('')
            } else if (node.tagName === 'img') {
                add(node.properties['alt'] ?? '')
            } else if (BLOCKS.has(node.tagName)) {
                lines.push('')
                walk(node.children)
                lines.push('')
            } else {
                // A cell of a table is a word of its row.
                const cell = node.tagName === 'td' || node.tagName === 'th'
                if (cell) add(' ')
                walk(node.children)
                if (cell) add(' ')
            }
        }
    }
    const nodes = fromHtml(html, { fragment: true }).children
    walk(nodes)
    const line = lines.find((one) => !isBlank(one))
    if (line !== undefined) return line.replace(/\s+/gu, ' ').trim()
    // A card that shows no text but shows something (a rule) has no name, as before.
    return nodes.every(showsNothing) ? EMPTY_CARD : ''
}

/**
 * HTML that the full-text index does not read (issue 173, D18): the text of
 * a published note on a card of a canvas is on the page of the note, so it
 * does not count two times. With `embedsOnly`, only the embeds of a note in
 * it (a text card that embeds a note); else all of it (the start of a note,
 * a heading or a block of a note on a file card).
 */
function outsideSearch(html: string, embedsOnly = false): string {
    const tree: Root = fromHtml(html, { fragment: true })
    const mark = (nodes: readonly ElementContent[] | Root['children'], top: boolean): void => {
        for (const node of nodes) {
            if (node.type !== 'element') continue
            const classes = node.properties['className']
            const embed = Array.isArray(classes) && classes.includes('note-embed')
            if (embedsOnly ? embed : top) {
                node.properties['dataPagefindIgnore'] = ''
                continue
            }
            if (embedsOnly) mark(node.children, false)
        }
    }
    if (!embedsOnly) {
        // A text at the top has no element to mark: it goes into one.
        tree.children = tree.children.map((node) =>
            node.type === 'text' && node.value.trim() !== ''
                ? { type: 'element', tagName: 'span', properties: {}, children: [node] }
                : node
        )
    }
    mark(tree.children, true)
    return toHtml(tree)
}

/**
 * True when a node of a converted card shows nothing: white space and
 * invisible format characters, a line break, or a paragraph of such nodes
 * only, as the conversion leaves for a comment on its own line (issue 175).
 */
function showsNothing(node: RootContent | ElementContent): boolean {
    if (node.type === 'comment') return true
    if (node.type === 'text') return isBlank(node.value)
    if (node.type !== 'element') return false
    if (node.tagName === 'br') return true
    return node.tagName === 'p' && node.children.every(showsNothing)
}

/** The nodes of a fragment of HTML that show something. */
function elementsOf(
    nodes: readonly (RootContent | ElementContent)[]
): (RootContent | ElementContent)[] {
    return nodes.filter((node) => !showsNothing(node))
}

/**
 * The link path of the embed that is the one content of a text card: its
 * markup is one paragraph with one embed mark and nothing else (issue 175).
 */
function loneEmbedOf(markup: string): string | undefined {
    const [paragraph, ...more] = elementsOf(fromHtml(markup, { fragment: true }).children)
    if (paragraph?.type !== 'element' || paragraph.tagName !== 'p' || more.length > 0) return
    const [mark, ...rest] = elementsOf(paragraph.children)
    if (
        mark?.type !== 'element' ||
        mark.tagName !== MARK.link ||
        mark.properties['dataEmbed'] === undefined ||
        rest.length > 0
    ) {
        return undefined
    }
    return decode(mark.properties['dataLink']) ?? ''
}

/** True when the page step shows a card as the plain text of a link that cannot show, and nothing else. */
function isPlainTextOnly(html: string): boolean {
    const [paragraph, ...more] = elementsOf(fromHtml(html, { fragment: true }).children)
    if (paragraph?.type !== 'element' || paragraph.tagName !== 'p' || more.length > 0) return false
    const [span, ...rest] = elementsOf(paragraph.children)
    const classes = span?.type === 'element' ? span.properties['className'] : undefined
    return rest.length === 0 && Array.isArray(classes) && classes.includes('not-published')
}

/** The two forms of a published canvas, and its board for an embed. */
export interface CanvasForms {
    /** The HTML of its page: the board and the list. */
    readonly html: string
    /** Its Markdown form (issue 172). */
    readonly markdown: string
    /**
     * Its static board for an embed in a note (issue 166, D16): the picture
     * of its page in the far view, without what shows near (the HTML of the
     * cards, the labels of the groups), which needs the module of the board.
     */
    readonly embed: string
    /** Its file to download, JSON Canvas 1.0 (issue 189): what the page shows, with no withheld card. */
    readonly file: string
}

/**
 * Where a link path of a note leads among the published canvases with a page
 * of a build (issue 166): the entry of a note has no item for a canvas, so
 * the build resolves the link by the rules of the tool ("The target of a link
 * path"), with those canvases as the only files. With `boardOf`, an embed is
 * the board of the canvas; without it, a link (a board never holds a board).
 */
export function canvasLinksOf(
    canvases: readonly Pick<PublishedCanvas, 'vaultPath' | 'path'>[],
    boardOf?: (vaultPath: string) => string | undefined
): (from: string, linkPath: string) => CanvasLink | undefined {
    const index = new LinkIndex(canvases.map((canvas) => canvas.vaultPath))
    const byPath = new Map(canvases.map((canvas) => [canvas.vaultPath, canvas]))
    return (from, linkPath) => {
        const target = index.targetOf(linkPath, from)
        const canvas = target === undefined ? undefined : byPath.get(target)
        if (canvas === undefined) return undefined
        const board = boardOf?.(canvas.vaultPath)
        return board === undefined ? { path: canvas.path } : { path: canvas.path, board }
    }
}

/** The picture of the page of a canvas, as an embed shows it: the far view, and nothing that a script needs. */
function embedOf(html: string): string {
    const tree: Root = fromHtml(html, { fragment: true })
    let picture: Element | undefined
    const find = (nodes: readonly (RootContent | ElementContent)[]): void => {
        for (const node of nodes) {
            if (picture !== undefined || node.type !== 'element') continue
            if (node.tagName === 'svg' && node.properties['dataCvPicture'] !== undefined) {
                picture = node
            } else {
                find(node.children)
            }
        }
    }
    find(tree.children)
    if (picture === undefined) return ''
    const far = (nodes: ElementContent[]): ElementContent[] =>
        nodes.flatMap((node): ElementContent[] => {
            if (node.type !== 'element') return [node]
            if (node.properties['dataCvNear'] !== undefined) return []
            // No list and no script in a note: nothing for the selection (issue 176).
            delete node.properties['ariaDescribedBy']
            delete node.properties['dataCvEnds']
            // No list: no address of a card (issue 177).
            if (node.properties['dataCvCard'] !== undefined) node.properties['dataCvCard'] = ''
            node.children = far(node.children)
            return [node]
        })
    const { viewBox, ariaLabel } = picture.properties
    return toHtml({
        ...picture,
        properties: {
            viewBox,
            width: '100%',
            className: ['block', 'w-full', 'overflow-hidden', 'text-muted'],
            role: 'group',
            ariaLabel
        },
        children: far(picture.children)
    })
}

/** A card as the page and the Markdown form show it. */
interface Card extends ShownCard {
    /** Its block in the Markdown form. */
    readonly markdown: string
}

/** An absolute URL of the site. */
function siteUrl(path: string): string {
    return new URL(path, SITE_ORIGIN).href
}

/**
 * The HTML of the page of each published canvas of a build (the board and
 * the list), by its vault path.
 */
export async function canvasPagesOf(build: CanvasBuild): Promise<Map<string, string>> {
    return new Map([...(await canvasFormsOf(build))].map(([path, forms]) => [path, forms.html]))
}

/**
 * The page and the Markdown form of each published canvas of a build, by its
 * vault path: both from one shown canvas, with the same cards.
 */
export async function canvasFormsOf(build: CanvasBuild): Promise<Map<string, CanvasForms>> {
    const notes = new Map(build.notes.map((note) => [note.vaultPath, note]))
    const boards = new Map(build.canvases.map((canvas) => [canvas.vaultPath, canvas]))
    const sources = new Map<string, string>()
    const sourceOf = async (vaultPath: string): Promise<string> => {
        const known = sources.get(vaultPath)
        if (known !== undefined) return known
        const source = await build.readNote(vaultPath)
        sources.set(vaultPath, source)
        return source
    }
    const keyOf = (canvas: PublishedCanvas, node: CanvasNode): string =>
        `${canvas.vaultPath}#${node.id}`
    /** The vault path that the links of each card are read from: the canvas, or the note of a card of a whole note. */
    const linksFrom = new Map<string, string>()
    const shown = new Map<string, Canvas>()
    const cardNotes: SiteNote[] = []
    const wholeNotes = new Set<string>()
    /** The text cards whose one content is an embed, with the link path of the embed (issue 175). */
    const loneEmbeds = new Map<string, string>()
    /** The addresses of the link cards of a video, for their previews (issue 169). */
    const videos: PreviewTarget[] = []
    for (const canvas of build.canvases) {
        // The second guard (D5): a file card shows only when this build
        // publishes its note or canvas, or has its file as an attachment of
        // the canvas; the image behind a group only when it is an image that
        // the canvas has as an attachment (issue 179).
        const attached = new Set(canvas.attachments.map((file) => file.link))
        const files = new Map(canvas.attachments.map((file) => [file.link, file]))
        const read = shownCanvas(
            readCleanedCanvas(await build.readStored(canvas.vaultPath), `the canvas ${canvas.id}`),
            (file) => notes.has(file) || boards.has(file) || attached.has(file),
            (file) => {
                const image = files.get(file)
                return image !== undefined && isImageName(image.name) && isImageName(file)
            }
        )
        shown.set(canvas.vaultPath, read)
        for (const node of read.nodes) {
            const key = keyOf(canvas, node)
            if (node.type === 'text') {
                const text = await build.markup(node.text)
                const embed = loneEmbedOf(text)
                if (embed !== undefined) loneEmbeds.set(key, embed)
                linksFrom.set(key, canvas.vaultPath)
                cardNotes.push({
                    vaultPath: key,
                    path: canvas.path,
                    markup: text,
                    links: new Map(canvas.links.map((link) => [link.link, link.path])),
                    files
                })
                continue
            }
            if (node.type === 'link' && isVideoAddress(node.url)) {
                // The line of a video in a note: the page step makes its video card (CARD-09).
                videos.push({ url: node.url, video: true })
                cardNotes.push({
                    vaultPath: key,
                    path: canvas.path,
                    markup: `<${MARK.cards}><${MARK.card} data-url="${escaped(node.url)}" data-video="">${escaped(node.url)}</${MARK.card}></${MARK.cards}>`,
                    links: new Map(),
                    files: new Map()
                })
                continue
            }
            if (node.type !== 'file' || boards.has(node.file)) continue
            const note = notes.get(node.file)
            if (note !== undefined) {
                const source = await sourceOf(note.vaultPath)
                const heading = node.subpath?.slice(1)
                if (heading === undefined || heading === firstHeading(source)) {
                    // A card of a whole note (D7), or of the heading that is its title (D23).
                    wholeNotes.add(key)
                    linksFrom.set(key, note.vaultPath)
                    cardNotes.push({
                        vaultPath: key,
                        path: note.path,
                        markup: await build.markup(startOf(source, cardTextLimit(node)).text),
                        links: new Map(note.links.map((link) => [link.link, link.path])),
                        files: new Map(note.attachments.map((file) => [file.link, file]))
                    })
                    continue
                }
            }
            // An embed of the file: the page step shows it by the rules of an embed in a note.
            const fragment = node.subpath === undefined ? '' : node.subpath.slice(1)
            cardNotes.push({
                vaultPath: key,
                path: canvas.path,
                markup: `<note-link data-link="${encode(node.file)}"${
                    fragment === '' ? '' : ` data-fragment="${encode(fragment)}"`
                } data-embed="">${escaped(nameOf(node.file))}</note-link>`,
                links: new Map(note === undefined ? [] : [[node.file, node.file]]),
                files
            })
        }
    }
    // A link of a card to a canvas leads to its page; an embed of a canvas in
    // a card is a link too, never a board (D8, issue 166).
    const canvasLink = canvasLinksOf(build.canvases)
    const previewOf =
        videos.length === 0 || build.previews === undefined
            ? undefined
            : await build.previews(videos)
    const pages = new SitePages([...build.siteNotes, ...cardNotes], {
        ...build.options,
        previewOf: (target) => previewOf?.(target) ?? build.options?.previewOf?.(target),
        canvasOf: (from, linkPath) => canvasLink(linksFrom.get(from) ?? from, linkPath)
    })
    // A text card whose one line is an embed that cannot show is a withheld
    // card (issue 175, D27): its note or file is not published in this build,
    // so the page step would show its link text, or it is a view of the Bases
    // plugin, which the site never runs (REN-14). Nothing of its text shows.
    for (const canvas of build.canvases) {
        const read = shown.get(canvas.vaultPath)
        if (read === undefined) continue
        const files = new Map(canvas.attachments.map((file) => [file.link, file]))
        const cannotShow = (node: TextNode): boolean => {
            const key = keyOf(canvas, node)
            const embed = loneEmbeds.get(key)
            if (embed === undefined) return false
            const name = files.get(embed)?.name
            return (
                (name !== undefined && /\.base$/iu.test(name)) || isPlainTextOnly(pages.render(key))
            )
        }
        shown.set(canvas.vaultPath, {
            ...read,
            nodes: read.nodes.map((node) =>
                node.type === 'text' && cannotShow(node) ? withheld(node) : node
            )
        })
    }
    const fileCard = (canvas: PublishedCanvas, node: FileNode): Card => {
        const key = keyOf(canvas, node)
        const board = boards.get(node.file)
        if (board !== undefined) {
            // A board never holds a board (D8): a link to its page.
            return {
                title: board.title,
                html: `<p><a href="${escaped(board.path)}">${escaped(board.title)}</a></p>`,
                markdown: link(board.title, siteUrl(board.path))
            }
        }
        const note = notes.get(node.file)
        if (note !== undefined) {
            const fragment = node.subpath?.slice(1)
            const whole = wholeNotes.has(key)
            const title =
                whole || fragment === undefined ? note.title : `${note.title} > ${fragment}`
            const href = whole ? note.path : pages.linkOf(key, node.file, fragment ?? '')
            const anchor =
                href === undefined
                    ? escaped(title)
                    : `<a href="${escaped(href)}">${escaped(title)}</a>`
            return {
                title,
                html: `<p class="font-semibold">${anchor}</p>${outsideSearch(pages.render(key))}`,
                markdown: href === undefined ? plainText(title) : link(title, siteUrl(href))
            }
        }
        // An attachment of the canvas: the second guard showed it.
        const file = canvas.attachments.find((item) => item.link === node.file)
        const name = nameOf(node.file)
        return {
            title: name,
            html: pages.render(key),
            markdown: file === undefined ? plainText(name) : link(name, siteUrl(file.url))
        }
    }
    const result = new Map<string, CanvasForms>()
    for (const canvas of build.canvases) {
        const read = shown.get(canvas.vaultPath)
        if (read === undefined) continue
        // Each card is made one time, for the page and for the Markdown form.
        const cards = new Map<CanvasNode, Card>()
        const cardOf = (node: TextNode | FileNode | LinkNode): Card => {
            const known = cards.get(node)
            if (known !== undefined) return known
            let card: Card
            if (node.type === 'text') {
                const html = pages.render(keyOf(canvas, node))
                card = {
                    title: shownName(html),
                    html: outsideSearch(html, true),
                    markdown: node.text
                }
            } else if (node.type === 'link' && isVideoAddress(node.url)) {
                // The video card of a note (issue 169): far, its title is its host, as every link card.
                card = {
                    title: hostOf(node.url),
                    html: pages.render(keyOf(canvas, node)),
                    markdown: addressLink(hostOf(node.url), node.url)
                }
            } else if (node.type === 'link') {
                card = {
                    title: hostOf(node.url),
                    html: `<p><a href="${escaped(node.url)}" rel="noopener">${escaped(hostOf(node.url))}</a></p><p class="text-xs text-muted break-words">${escaped(node.url)}</p>`,
                    markdown: addressLink(hostOf(node.url), node.url)
                }
            } else {
                card = fileCard(canvas, node)
            }
            cards.set(node, card)
            return card
        }
        const html = renderCanvas(read, {
            title: canvas.title,
            cardOf,
            imageOf: (file) => canvas.attachments.find((item) => item.link === file)
        })
        result.set(canvas.vaultPath, {
            html,
            embed: embedOf(html),
            markdown: canvasMarkdown(read, {
                title: canvas.title,
                url: siteUrl(canvas.path),
                cardOf
            }),
            file: canvasFileText(read, {
                addressOf: (node) => {
                    const page = boards.get(node.file)?.path ?? notes.get(node.file)?.path
                    if (page !== undefined) return siteUrl(page)
                    const item = canvas.attachments.find((file) => file.link === node.file)
                    return item === undefined ? undefined : siteUrl(item.url)
                },
                imageOf: (file) => {
                    const item = canvas.attachments.find((one) => one.link === file)
                    return item === undefined ? undefined : siteUrl(item.url)
                }
            })
        })
    }
    return result
}

/**
 * The time of the last change of a canvas that the site knows, for its
 * `lastmod` in the sitemaps and the name of its file: the time of its last
 * publication, because a canvas has no properties. `undefined` when it is
 * not known.
 */
export function canvasLastUpdate(
    canvas: Pick<PublishedCanvas, 'lastPublished'>
): string | undefined {
    return lastUpdateOf({ lastPublished: canvas.lastPublished, updated: undefined })
}

/**
 * The name of the file of a canvas to download (issue 189): its title, the
 * host of the site and the day of its last change, never the day of the
 * build, so its page stays the same until the canvas changes (R198).
 */
export function canvasFileName(
    canvas: Pick<PublishedCanvas, 'lastPublished' | 'title'>,
    host: string
): string {
    return canvasDownloadName(
        canvas.title,
        host,
        canvasLastUpdate(canvas)?.slice(0, 'YYYY-MM-DD'.length)
    )
}

/** The description of the page of a canvas: its page and its line in `llms.txt` (issue 172). */
export function canvasDescription(title: string): string {
    return `The canvas ${title}: its cards, groups and edges, as a board and as a list.`
}
