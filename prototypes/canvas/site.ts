import { attachmentPath, canonicalPath, folderPath } from '@dsebastien-website/resolver'
import { bytesHash } from '../../apps/plugin/src/publishing/hash.ts'
import { LinkIndex, linksOf } from '../../apps/plugin/src/publishing/links.ts'
import { encode } from '../../apps/site/src/rendering/mark.ts'
import { markdownProcessor } from '../../apps/site/src/rendering/markup.ts'
import { SitePages, type FileLink, type SiteNote } from '../../apps/site/src/rendering/page.ts'
import { readCanvas, shownCanvas, type Canvas, type CanvasNode, type FileNode } from './canvas.ts'
import { cardTextLimit, startOf } from './excerpt.ts'
import { renderCanvas, type ShownFile } from './render.ts'
import { INVENTED, type Vault, type VaultFile } from './vault.ts'

// The path of a vault to its pages (prototype of issue 82), with the real
// parts of the site wherever they exist:
//
// 1. The tool: the filter of a canvas (`shownCanvas`) on what is published,
//    then the text that would reach the content store (`stored`). The links
//    of a text card are resolved with the link rules of the tool
//    (`linksOf`), as the links of a note.
// 2. The build reads that text only. It runs the filter again on its own
//    state, converts each text card with the Markdown processor of the site
//    (`markdownProcessor`), and resolves every link and embed with the page
//    step of the site (`SitePages`): a text card and a file card are, for
//    that step, small notes of their own.

const IMAGES = new Set(['avif', 'bmp', 'gif', 'jpeg', 'jpg', 'png', 'svg', 'webp'])

/** The mark that stands for an embed of a canvas until the fragment of the canvas takes its place. */
const EMBED_MARK = 'canvas-embed'

function nameOf(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1)
}

function endOf(path: string): string {
    const name = nameOf(path)
    const dot = name.lastIndexOf('.')
    return dot === -1 ? '' : name.slice(dot + 1).toLowerCase()
}

function titleOf(path: string): string {
    const name = nameOf(path)
    const dot = name.lastIndexOf('.')
    return dot === -1 ? name : name.slice(0, dot)
}

/**
 * The path of the page of a canvas: its vault path with its ending, each
 * segment encoded as the path of a note (the encoding of `canonicalPath`).
 */
export function canvasPath(vaultPath: string): string {
    return folderPath(vaultPath)
}

/**
 * A file card of the heading that is the title of its note is a card of the
 * whole note: Obsidian writes such a card when the author picks the first
 * heading, and the card would show the title two times and the note uncut.
 */
function wholeNote<T extends CanvasNode>(node: T): T {
    if (node.type === 'file' && node.subpath === `#${titleOf(node.file)}`) {
        const { subpath: _subpath, ...whole } = node
        return whole as T
    }
    return node
}

/** A page of the prototype. */
export interface PrototypePage {
    readonly vaultPath: string
    readonly href: string
    readonly title: string
    /** The HTML of the body of the page. */
    readonly html: string
    readonly kind: 'note' | 'canvas'
    /** The embed of a canvas, as a note shows it. */
    readonly embed?: string
}

/** The site of a vault. */
export interface PrototypeSite {
    /** What the tool would write into the content store for each published canvas, by its vault path. */
    readonly stored: ReadonlyMap<string, string>
    readonly pages: readonly PrototypePage[]
    /** The files of the attachment storage, by their address. */
    readonly files: ReadonlyMap<string, VaultFile>
}

export async function buildSite(vault: Vault = INVENTED): Promise<PrototypeSite> {
    const published = new Set(vault.notes.filter((note) => note.published).map((note) => note.path))
    const texts = new Map(vault.notes.map((note) => [note.path, note.text]))
    const canvases = new Set(
        vault.canvases.filter((each) => each.published).map((each) => each.path)
    )
    const index = new LinkIndex([
        ...vault.notes.map((note) => note.path),
        ...vault.files.map((file) => file.path),
        ...vault.canvases.map((canvas) => canvas.path)
    ])
    // No file of the vault of the prototype is under a guard.
    const guarded = new Set<string>()
    /** The page of a note: of the prototype, or of the site that has the notes. */
    const noteHref = (path: string): string => `${vault.notesSite ?? ''}${canonicalPath(path)}`

    // The attachment storage: each file under the hash of its bytes.
    const files = new Map<string, VaultFile>()
    const fileLinks = new Map<string, FileLink>()
    for (const file of vault.files) {
        const url = attachmentPath(bytesHash(await file.bytes()), file.path)
        files.set(url, file)
        fileLinks.set(file.path, { url, name: nameOf(file.path) })
    }

    // 1. The tool: what reaches the content store.
    const isShown = (path: string): boolean =>
        published.has(path) || fileLinks.has(path) || canvases.has(path)
    const stored = new Map<string, string>()
    for (const canvas of vault.canvases) {
        if (canvas.published) {
            const cleaned = shownCanvas(readCanvas(await canvas.text()), isShown)
            stored.set(canvas.path, `${JSON.stringify(cleaned, null, 2)}\n`)
        }
    }

    // 2. The build. From here on, nothing reads a canvas of the vault.
    const renderer = await markdownProcessor().createRenderer({ syntaxHighlight: false })
    /** The markup of a text, with an embed of a published canvas as a mark of its own. */
    const markupOf = async (text: string, from: string): Promise<string> =>
        (await renderer.render(text)).code.replace(
            /<note-link data-link="([^"]*)" data-embed(?:="")?>[^<]*<\/note-link>/gu,
            (mark, link: string) => {
                const target = index.targetOf(decodeURIComponent(link), from)
                return target !== undefined && canvases.has(target)
                    ? `<${EMBED_MARK} data-canvas="${encode(target)}"></${EMBED_MARK}>`
                    : mark
            }
        )
    /** The targets of the links of a text, as the manifest entry of a note gives them to the build. */
    const targetsOf = (
        text: string,
        from: string
    ): { links: Map<string, string>; files: Map<string, FileLink> } => {
        const targets = linksOf(text, from, index, guarded)
        const links = new Map(targets.links.map(({ link, path }) => [link, path]))
        const linked = new Map<string, FileLink>()
        for (const { link, path } of targets.files) {
            const file = canvases.has(path)
                ? { url: canvasPath(path), name: nameOf(path) }
                : fileLinks.get(path)
            if (file !== undefined) linked.set(link, file)
        }
        return { links, files: linked }
    }

    const siteNotes: SiteNote[] = []
    for (const note of vault.notes) {
        if (!note.published) continue
        siteNotes.push(
            note.text === undefined
                ? // A note that is only the target of a link: its page is elsewhere.
                  {
                      vaultPath: note.path,
                      path: noteHref(note.path),
                      markup: '',
                      links: new Map(),
                      files: new Map()
                  }
                : {
                      vaultPath: note.path,
                      path: noteHref(note.path),
                      markup: await markupOf(note.text, note.path),
                      ...targetsOf(note.text, note.path)
                  }
        )
    }
    const read = new Map<string, Canvas>()
    /** The file cards whose note has more text than the card shows. */
    const cut = new Set<string>()
    const cardKey = (canvas: string, node: string): string => `${canvas}#${node}`
    for (const [path, text] of stored) {
        const canvas = shownCanvas(readCanvas(text), isShown)
        read.set(path, canvas)
        for (const each of canvas.nodes) {
            const node = wholeNote(each)
            const key = cardKey(path, node.id)
            if (node.type === 'text') {
                siteNotes.push({
                    vaultPath: key,
                    path: canvasPath(path),
                    markup: await markupOf(node.text, path),
                    ...targetsOf(node.text, path)
                })
            } else if (node.type === 'file' && node.subpath === undefined) {
                const whole = texts.get(node.file)
                if (published.has(node.file) && whole !== undefined) {
                    // A card of a note shows the start of the note (D7): a
                    // small note of its own, with the links of the note.
                    const start = startOf(whole, titleOf(node.file), cardTextLimit(node))
                    if (start.cut) cut.add(key)
                    siteNotes.push({
                        vaultPath: key,
                        path: noteHref(node.file),
                        markup: await markupOf(start.text, node.file),
                        ...targetsOf(start.text, node.file)
                    })
                    continue
                }
            }
            if (node.type === 'file' && (published.has(node.file) || fileLinks.has(node.file))) {
                // Any other file card is an embed of its file: the page step
                // shows a heading of a note, an image or a link, by its own rules.
                const fragment = node.subpath === undefined ? '' : node.subpath.slice(1)
                const file = fileLinks.get(node.file)
                siteNotes.push({
                    vaultPath: key,
                    path: canvasPath(path),
                    markup: `<note-link data-link="${encode(node.file)}"${
                        fragment === '' ? '' : ` data-fragment="${encode(fragment)}"`
                    } data-embed="">${nameOf(node.file)}</note-link>`,
                    links: new Map(published.has(node.file) ? [[node.file, node.file]] : []),
                    files: new Map(file === undefined ? [] : [[node.file, file]])
                })
            }
        }
    }
    const pages = new SitePages(siteNotes)

    /** An embed of a canvas inside a card is a link: a board never holds a board. */
    const withCanvasLinks = (html: string): string =>
        html.replace(
            new RegExp(`<${EMBED_MARK} data-canvas="([^"]*)"></${EMBED_MARK}>`, 'gu'),
            (_mark, encoded: string) => {
                const path = decodeURIComponent(encoded)
                return `<a href="${canvasPath(path)}">${titleOf(path)}</a>`
            }
        )

    const fileOf = (canvas: string, card: FileNode): ShownFile | undefined => {
        const node = wholeNote(card)
        const key = cardKey(canvas, node.id)
        if (published.has(node.file)) {
            const fragment = node.subpath === undefined ? '' : node.subpath.slice(1)
            const title = titleOf(node.file)
            const href =
                fragment === '' ? noteHref(node.file) : pages.linkOf(key, node.file, fragment)
            return {
                kind: 'note',
                title: fragment === '' ? title : `${title} > ${fragment}`,
                ...(href === undefined ? {} : { href }),
                html: withCanvasLinks(pages.render(key)),
                ...(cut.has(key) ? { more: true } : {})
            }
        }
        const file = fileLinks.get(node.file)
        if (file !== undefined) {
            return IMAGES.has(endOf(node.file))
                ? { kind: 'image', title: file.name, href: file.url, html: pages.render(key) }
                : { kind: 'file', title: file.name, href: file.url, html: '' }
        }
        if (canvases.has(node.file)) {
            return {
                kind: 'file',
                title: titleOf(node.file),
                href: canvasPath(node.file),
                html: ''
            }
        }
        return undefined
    }

    let embeds = 0
    const fragmentOf = (path: string, form: 'page' | 'embed'): string => {
        const canvas = read.get(path)
        if (canvas === undefined) return ''
        embeds += 1
        return renderCanvas(canvas, {
            prefix: form === 'page' ? 'canvas' : `canvas-${String(embeds)}`,
            title: titleOf(path),
            form,
            href: canvasPath(path),
            textOf: (node) => withCanvasLinks(pages.render(cardKey(path, node.id))),
            fileOf: (node) => fileOf(path, node)
        })
    }

    const result: PrototypePage[] = []
    for (const path of read.keys()) {
        result.push({
            vaultPath: path,
            href: canvasPath(path),
            title: titleOf(path),
            html: fragmentOf(path, 'page'),
            kind: 'canvas',
            embed: fragmentOf(path, 'embed')
        })
    }
    for (const note of vault.notes) {
        // The pages of the notes are on another site: the prototype has the canvases only.
        if (!note.published || note.text === undefined || vault.notesSite !== undefined) continue
        const page = pages.page(note.path)
        const embed = new RegExp(
            `(?:<p>\\s*)?<${EMBED_MARK} data-canvas="([^"]*)"></${EMBED_MARK}>(?:\\s*</p>)?`,
            'gu'
        )
        result.push({
            vaultPath: note.path,
            href: canonicalPath(note.path),
            title: page.heading?.text ?? titleOf(note.path),
            html: page.html.replace(embed, (_mark, encoded: string) =>
                fragmentOf(decodeURIComponent(encoded), 'embed')
            ),
            kind: 'note'
        })
    }
    return { stored, pages: result, files }
}
