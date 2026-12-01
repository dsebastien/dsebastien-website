import { attachmentPath, canonicalPath, folderPath } from '@dsebastien-website/resolver'
import { bytesHash } from '../../apps/plugin/src/publishing/hash.ts'
import { LinkIndex, linksOf } from '../../apps/plugin/src/publishing/links.ts'
import { encode } from '../../apps/site/src/rendering/mark.ts'
import { markdownProcessor } from '../../apps/site/src/rendering/markup.ts'
import { SitePages, type FileLink, type SiteNote } from '../../apps/site/src/rendering/page.ts'
import { readCanvas, shownCanvas, type Canvas, type FileNode } from './canvas.ts'
import { renderCanvas, type ShownFile } from './render.ts'
import { CANVASES, FILES, NOTES, type VaultFile } from './vault.ts'

// The path of the invented vault to its pages (prototype of issue 82), with
// the real parts of the site wherever they exist:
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

/** A page of the prototype. */
export interface PrototypePage {
    readonly vaultPath: string
    readonly href: string
    readonly title: string
    /** The HTML of the body of the page. */
    readonly html: string
    readonly kind: 'note' | 'canvas'
}

/** The site of the invented vault. */
export interface PrototypeSite {
    /** What the tool would write into the content store for each published canvas, by its vault path. */
    readonly stored: ReadonlyMap<string, string>
    readonly pages: readonly PrototypePage[]
    /** The files of the attachment storage, by their address. */
    readonly files: ReadonlyMap<string, VaultFile>
}

export async function buildSite(): Promise<PrototypeSite> {
    const published = new Set(NOTES.filter((note) => note.published).map((note) => note.path))
    const canvases = new Set(CANVASES.filter((each) => each.published).map((each) => each.path))
    const index = new LinkIndex([
        ...NOTES.map((note) => note.path),
        ...FILES.map((file) => file.path),
        ...CANVASES.map((canvas) => canvas.path)
    ])
    // No file of the invented vault is under a guard.
    const guarded = new Set<string>()

    // The attachment storage: each file under the hash of its bytes.
    const files = new Map<string, VaultFile>()
    const fileLinks = new Map<string, FileLink>()
    for (const file of FILES) {
        const url = attachmentPath(bytesHash(await file.bytes()), file.path)
        files.set(url, file)
        fileLinks.set(file.path, { url, name: nameOf(file.path) })
    }

    // 1. The tool: what reaches the content store.
    const isShown = (path: string): boolean =>
        published.has(path) || fileLinks.has(path) || canvases.has(path)
    const stored = new Map<string, string>()
    for (const canvas of CANVASES) {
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
    for (const note of NOTES) {
        if (!note.published) continue
        siteNotes.push({
            vaultPath: note.path,
            path: canonicalPath(note.path),
            markup: await markupOf(note.text, note.path),
            ...targetsOf(note.text, note.path)
        })
    }
    const read = new Map<string, Canvas>()
    const cardKey = (canvas: string, node: string): string => `${canvas}#${node}`
    for (const [path, text] of stored) {
        const canvas = shownCanvas(readCanvas(text), isShown)
        read.set(path, canvas)
        for (const node of canvas.nodes) {
            if (node.type === 'text') {
                siteNotes.push({
                    vaultPath: cardKey(path, node.id),
                    path: canvasPath(path),
                    markup: await markupOf(node.text, path),
                    ...targetsOf(node.text, path)
                })
            } else if (
                node.type === 'file' &&
                (published.has(node.file) || fileLinks.has(node.file))
            ) {
                // A file card is an embed of its file: the page step shows a
                // note, a heading of it, an image or a link, by its own rules.
                const fragment = node.subpath === undefined ? '' : node.subpath.slice(1)
                const file = fileLinks.get(node.file)
                siteNotes.push({
                    vaultPath: cardKey(path, node.id),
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

    const fileOf = (canvas: string, node: FileNode): ShownFile | undefined => {
        const key = cardKey(canvas, node.id)
        if (published.has(node.file)) {
            const fragment = node.subpath === undefined ? '' : node.subpath.slice(1)
            const title = titleOf(node.file)
            const href = pages.linkOf(key, node.file, fragment)
            // The title of the card names the note: the H1 of the note is not shown a second time.
            const html = withCanvasLinks(pages.render(key)).replace(
                /^(<div class="note-embed"[^>]*>)\s*<h[1-6][^>]*>([^<]*)<\/h[1-6]>/u,
                (all, open: string, heading: string) => (heading === title ? open : all)
            )
            return {
                kind: 'note',
                title: fragment === '' ? title : `${title} > ${fragment}`,
                ...(href === undefined ? {} : { href }),
                html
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
            kind: 'canvas'
        })
    }
    for (const note of NOTES) {
        if (!note.published) continue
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
