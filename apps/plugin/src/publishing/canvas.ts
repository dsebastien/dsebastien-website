import { toCanonicalJson } from './canonical.ts'
import type { CanonicalValue } from './canonical.ts'
import { bytesHash } from './hash.ts'
import { parseJson } from './json.ts'
import { isCanvasPath, linkPathsOf, linksOfPaths } from './links.ts'
import type { LinkIndex, NoteLink, Targets } from './links.ts'
import { smallLetters } from '@dsebastien-website/resolver'
import { compareCodePoints, sortByCodePoint } from './order.ts'

// A canvas of the vault (R129, issue 161): a file in the form of JSON Canvas
// 1.0 that the author selects as a note. Only its cleaned canvas leaves the
// vault: an allow list of the four kinds of node, their keys and the edges,
// and a withheld card for each file card whose file is not shown. The rules
// are the section "Canvases" of `documentation/Canonical Form.md`. The Rust
// twin is `cli/src/canvas.rs`; the shared cases are
// `fixtures/canonical/canvas.json`.

/** The version of the cleaning step of a canvas, apart from the version of a note. */
export const CANVAS_CLEANING_VERSION = 1

/** The folder of the cleaned canvases in the content store. */
export const CANVASES_FOLDER = 'canvases'

/** The `type` of a withheld card: JSON Canvas has no such kind. */
export const WITHHELD = 'withheld'

/**
 * True when the vault path is a canvas of the scan: its name ends in
 * `.canvas`, in small letters, as a note ends in `.md`. A name that ends in
 * `.canvas` in another letter case is no canvas and no attachment.
 */
export function isCanvasFile(path: string): boolean {
    return path.endsWith('.canvas')
}

/** The file of a published note or canvas in the content store: `notes/<path>` or `canvases/<path>`. */
export function contentFileOf(path: string): string {
    return isCanvasFile(path) ? `${CANVASES_FOLDER}/${path}` : `notes/${path}`
}

/** The sides of a card that an end of an edge can take. */
const SIDES: ReadonlySet<string> = new Set(['top', 'right', 'bottom', 'left'])

/** The ends of an edge. */
const ENDS: ReadonlySet<string> = new Set(['none', 'arrow'])

/** The styles of the image behind a group. */
const BACKGROUND_STYLES: ReadonlySet<string> = new Set(['cover', 'ratio', 'repeat'])

/** The kinds of an image behind a group: the images of an embed in a note (issue 179). */
const IMAGE_KINDS: ReadonlySet<string> = new Set([
    'avif',
    'bmp',
    'gif',
    'jpeg',
    'jpg',
    'png',
    'svg',
    'webp'
])

/** A kept node of a canvas, before the cards are shown or withheld. */
type ReadNode =
    | { readonly kind: 'node'; readonly data: Record<string, CanonicalValue> }
    | {
          readonly kind: 'file'
          readonly data: Record<string, CanonicalValue>
          /** The box and the color, which a withheld card keeps. */
          readonly box: Record<string, CanonicalValue>
          readonly file: string
      }
    | {
          readonly kind: 'link'
          readonly data: Record<string, CanonicalValue>
          readonly box: Record<string, CanonicalValue>
          readonly url: string
      }
    | {
          readonly kind: 'group'
          readonly data: Record<string, CanonicalValue>
          /** The image behind the group, when it has one. */
          readonly background?: string
      }

/** A canvas as the cleaning step reads it, before the cards are shown or withheld. */
export interface ReadCanvas {
    readonly nodes: readonly ReadNode[]
    readonly edges: readonly Record<string, CanonicalValue>[]
    /** The link paths of the text of the text cards, each one time, sorted. */
    readonly linkPaths: readonly string[]
    /** The `file` of each file card, in the order of the nodes. */
    readonly cards: readonly string[]
    /** The image behind each group that has one, in the order of the nodes (issue 179). */
    readonly backgrounds: readonly string[]
}

/** A canvas that the tool holds (rule 9 of "The cleaned canvas"), with the reason. */
export type HeldCanvas = { readonly held: string }

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The refusal of a canvas that is not in the form of JSON Canvas 1.0. */
class NotCanvas extends Error {}

/** A required text. */
function text(object: Record<string, unknown>, key: string, where: string): string {
    const value = object[key]
    if (typeof value !== 'string') {
        throw new NotCanvas(`${where} has no text "${key}"`)
    }
    return value
}

/** Copies a key that is a text when it is there. */
function optionalText(
    object: Record<string, unknown>,
    key: string,
    where: string,
    into: Record<string, CanonicalValue>,
    allowed?: ReadonlySet<string>
): void {
    if (!(key in object)) {
        return
    }
    const value = object[key]
    if (typeof value !== 'string' || (allowed !== undefined && !allowed.has(value))) {
        throw new NotCanvas(`${where} has a key "${key}" of another form`)
    }
    into[key] = value
}

/** A required whole number of the canonical data. */
function whole(object: Record<string, unknown>, key: string, where: string): number {
    const value = object[key]
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
        throw new NotCanvas(`${where} has no whole number "${key}"`)
    }
    // A negative zero is the whole number 0.
    return value === 0 ? 0 : value
}

/** Each pair of a carriage return and a line feed becomes a line feed; a carriage return alone stays. */
function withLineFeeds(value: string): string {
    return value.replaceAll('\r\n', '\n')
}

/**
 * Reads the bytes of a canvas (rules 1 to 4 and 6 of "The cleaned canvas"):
 * the kept nodes and edges, the link paths of its text cards and the files of
 * its file cards. A canvas that is not valid UTF-8, not JSON, or not in the
 * form of JSON Canvas 1.0 is held, with the reason.
 */
export function readCanvas(bytes: Uint8Array): ReadCanvas | HeldCanvas {
    let value: unknown
    try {
        // The byte order mark stays: it is not JSON.
        value = parseJson(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes))
    } catch {
        return { held: 'the canvas is not JSON' }
    }
    try {
        return readCanvasValue(value)
    } catch (error) {
        if (error instanceof NotCanvas) {
            return { held: `the canvas is not in the form of JSON Canvas 1.0: ${error.message}` }
        }
        throw error
    }
}

function readCanvasValue(value: unknown): ReadCanvas {
    if (!isRecord(value)) {
        throw new NotCanvas('it is not an object')
    }
    // A `null` is there: it is no list.
    const nodesValue = 'nodes' in value ? value['nodes'] : []
    const edgesValue = 'edges' in value ? value['edges'] : []
    if (!Array.isArray(nodesValue) || !Array.isArray(edgesValue)) {
        throw new NotCanvas('its nodes or its edges are not a list')
    }
    const nodes: ReadNode[] = []
    const cards: string[] = []
    const backgrounds: string[] = []
    const linkPaths = new Set<string>()
    for (const [index, node] of (nodesValue as unknown[]).entries()) {
        const where = `the node ${String(index + 1)}`
        if (!isRecord(node)) {
            throw new NotCanvas(`${where} is not an object`)
        }
        const type = node['type']
        if (typeof type !== 'string') {
            throw new NotCanvas(`${where} has no text "type"`)
        }
        if (type !== 'text' && type !== 'file' && type !== 'link' && type !== 'group') {
            // A node of a plugin is left out whole.
            continue
        }
        const box: Record<string, CanonicalValue> = {
            height: whole(node, 'height', where),
            id: text(node, 'id', where),
            width: whole(node, 'width', where),
            x: whole(node, 'x', where),
            y: whole(node, 'y', where)
        }
        optionalText(node, 'color', where, box)
        const data: Record<string, CanonicalValue> = { ...box, type }
        if (type === 'text') {
            const cardText = withLineFeeds(text(node, 'text', where))
            data['text'] = cardText
            for (const linkPath of linkPathsOf(cardText)) {
                linkPaths.add(linkPath)
            }
            nodes.push({ kind: 'node', data })
        } else if (type === 'file') {
            const file = text(node, 'file', where)
            data['file'] = file
            optionalText(node, 'subpath', where, data)
            cards.push(file)
            nodes.push({ kind: 'file', data, box, file })
        } else if (type === 'link') {
            const url = text(node, 'url', where)
            data['url'] = url
            nodes.push({ kind: 'link', data, box, url })
        } else {
            optionalText(node, 'label', where, data)
            // The image behind a group (rule 9): its form is checked also when it is not shown.
            optionalText(node, 'background', where, data)
            optionalText(node, 'backgroundStyle', where, data, BACKGROUND_STYLES)
            const background = data['background']
            if (typeof background === 'string') {
                backgrounds.push(background)
                nodes.push({ kind: 'group', data, background })
            } else {
                delete data['backgroundStyle']
                nodes.push({ kind: 'group', data })
            }
        }
    }
    const ids = new Set(nodes.map((node) => node.data['id']))
    const edges: Record<string, CanonicalValue>[] = []
    for (const [index, edge] of (edgesValue as unknown[]).entries()) {
        const where = `the edge ${String(index + 1)}`
        if (!isRecord(edge)) {
            throw new NotCanvas(`${where} is not an object`)
        }
        const kept: Record<string, CanonicalValue> = {
            fromNode: text(edge, 'fromNode', where),
            id: text(edge, 'id', where),
            toNode: text(edge, 'toNode', where)
        }
        optionalText(edge, 'fromSide', where, kept, SIDES)
        optionalText(edge, 'toSide', where, kept, SIDES)
        optionalText(edge, 'fromEnd', where, kept, ENDS)
        optionalText(edge, 'toEnd', where, kept, ENDS)
        optionalText(edge, 'label', where, kept)
        optionalText(edge, 'color', where, kept)
        // An edge to no node of the cleaned canvas cannot be drawn.
        if (ids.has(kept['fromNode']) && ids.has(kept['toNode'])) {
            edges.push(kept)
        }
    }
    return { nodes, edges, linkPaths: sortByCodePoint([...linkPaths]), cards, backgrounds }
}

/** What the cleaning step needs to know of the vault and of the plan. */
export interface CanvasContext {
    /** The files of the scan, notes, canvases and other files: what a file card can show. */
    readonly files: ReadonlySet<string>
    /** The files that a guard excludes (a folder of the deny list, the ignore property, an Obsidian twin). */
    readonly guarded: ReadonlySet<string>
    /** The notes and the canvases that are published after the plan. */
    readonly published: ReadonlySet<string>
    /** The files of the scan and of the folders of the deny list, by their names. */
    readonly index: LinkIndex
}

/**
 * True when a file card of this file is shown (rule 5 of "The cleaned
 * canvas"): a note or a canvas that is published after the plan, or a file
 * that a note could have as an attachment. Every other card is withheld.
 */
export function isShownCard(file: string, context: CanvasContext): boolean {
    if (!context.files.has(file) || context.guarded.has(file)) {
        return false
    }
    if (file.endsWith('.md') || isCanvasFile(file)) {
        return context.published.has(file)
    }
    return !isCanvasPath(file) && !smallLetters(file).endsWith('.md')
}

/**
 * True when the image behind a group is shown (rule 9 of "The cleaned
 * canvas", issue 179): a file that a file card shows as another file (not a
 * note and not a canvas) whose name ends in a kind of image, in small letters.
 */
export function isShownBackground(file: string, context: CanvasContext): boolean {
    if (file.endsWith('.md') || isCanvasFile(file) || !isShownCard(file, context)) {
        return false
    }
    const name = file.slice(file.lastIndexOf('/') + 1)
    const dot = name.lastIndexOf('.')
    return (
        dot !== -1 &&
        IMAGE_KINDS.has(name.slice(dot + 1).replace(/[A-Z]/gu, (letter) => letter.toLowerCase()))
    )
}

/** The cleaned canvas, with its targets and its withheld cards. */
export interface CleanedCanvas {
    /** The cleaned canvas, in the canonical form. */
    readonly cleaned: string
    /** The links of the entry and the files of its attachments, each sorted by its link. */
    readonly targets: Targets
    /** The `file` of each withheld file card, in the order of the nodes. */
    readonly withheld: readonly string[]
    /** The `url` of each withheld link card, in the order of the nodes. */
    readonly withheldAddresses: readonly string[]
}

/**
 * The targets of a canvas (rule 4 of "The entry of a canvas in the
 * manifest"): the links of its text cards by the rules of a note, then one
 * item for each file card that is shown, with its file as the link, when
 * neither list has that link yet.
 */
export function canvasTargets(read: ReadCanvas, path: string, context: CanvasContext): Targets {
    const { links, files } = linksOfPaths(read.linkPaths, path, context.index, context.guarded)
    const taken = new Set([...links, ...files].map((item) => item.link))
    for (const file of read.cards) {
        if (taken.has(file) || !isShownCard(file, context)) {
            continue
        }
        taken.add(file)
        if (file.endsWith('.md')) {
            links.push({ link: file, path: file })
        } else if (!isCanvasFile(file)) {
            files.push({ link: file, path: file })
        }
    }
    // The image behind a group is an attachment of the canvas (issue 179).
    for (const file of read.backgrounds) {
        if (taken.has(file) || !isShownBackground(file, context)) {
            continue
        }
        taken.add(file)
        files.push({ link: file, path: file })
    }
    const byLink = (one: NoteLink, two: NoteLink): number => compareCodePoints(one.link, two.link)
    return { links: links.sort(byLink), files: files.sort(byLink) }
}

/** Cleans a canvas that `readCanvas` read: its shown cards and its withheld cards (rule 5). */
export function cleanCanvas(read: ReadCanvas, path: string, context: CanvasContext): CleanedCanvas {
    const withheld: string[] = []
    const withheldAddresses: string[] = []
    const nodes = read.nodes.map((node) => {
        if (node.kind === 'node') {
            return node.data
        }
        if (node.kind === 'group') {
            if (node.background === undefined || isShownBackground(node.background, context)) {
                return node.data
            }
            // The group shows with no image: nothing of the file leaves the vault.
            const { background: _background, backgroundStyle: _style, ...group } = node.data
            return group
        }
        if (node.kind === 'link') {
            if (isWebAddress(node.url)) {
                return node.data
            }
            withheldAddresses.push(node.url)
            return { ...node.box, type: WITHHELD }
        }
        if (isShownCard(node.file, context)) {
            return node.data
        }
        withheld.push(node.file)
        return { ...node.box, type: WITHHELD }
    })
    return {
        cleaned: toCanonicalJson({ edges: [...read.edges], nodes }),
        targets: canvasTargets(read, path, context),
        withheld,
        withheldAddresses
    }
}

/**
 * True when the address of a link card is an absolute `http` or `https`
 * address (rule 6 of "The cleaned canvas"): it starts with `http://` or
 * `https://` in small letters, has more after it, holds no control
 * character and no space (U+0000 to U+0020, U+007F to U+009F), and has no
 * `@` before its first `/`, `?` or `#` (no user information).
 */
export function isWebAddress(url: string): boolean {
    const rest = url.startsWith('https://')
        ? url.slice('https://'.length)
        : url.startsWith('http://')
          ? url.slice('http://'.length)
          : undefined
    if (rest === undefined || rest === '') {
        return false
    }
    // No user information: it can hold a password.
    if (/^[^/?#]*@/u.test(rest)) {
        return false
    }
    for (const character of url) {
        const code = character.codePointAt(0) ?? 0
        if (code <= 0x20 || (code >= 0x7f && code <= 0x9f)) {
            return false
        }
    }
    return true
}

/**
 * Rewrites a stored cleaned canvas (section "The stored canvases after a
 * removal"): each file card whose file is gone becomes a withheld card, each
 * group whose image is gone loses it, and every other node and every edge
 * stays. `undefined` when no card is gone.
 * It throws when the text is not an object with the lists `nodes` and
 * `edges`: only the tool writes it.
 */
export function withoutGoneCards(
    stored: string,
    gone: (file: string) => boolean
): { readonly cleaned: string; readonly files: readonly string[] } | undefined {
    const value: unknown = parseJson(stored)
    if (!isRecord(value) || !Array.isArray(value['nodes']) || !Array.isArray(value['edges'])) {
        throw new Error('a stored cleaned canvas is not an object with the lists nodes and edges')
    }
    const files: string[] = []
    const nodes = (value['nodes'] as unknown[]).map((node) => {
        if (
            isRecord(node) &&
            node['type'] === 'group' &&
            typeof node['background'] === 'string' &&
            gone(node['background'])
        ) {
            // A group whose image is gone keeps its frame and its label (issue 179).
            files.push(node['background'])
            const { background: _background, backgroundStyle: _style, ...group } = node
            return group
        }
        if (
            isRecord(node) &&
            node['type'] === 'file' &&
            typeof node['file'] === 'string' &&
            gone(node['file'])
        ) {
            files.push(node['file'])
            const box: Record<string, unknown> = { type: WITHHELD }
            for (const key of ['color', 'height', 'id', 'width', 'x', 'y']) {
                if (key in node) {
                    box[key] = node[key]
                }
            }
            return box
        }
        return node
    })
    if (files.length === 0) {
        return undefined
    }
    return {
        cleaned: toCanonicalJson({
            edges: value['edges'] as CanonicalValue[],
            nodes: nodes as CanonicalValue[]
        }),
        files
    }
}

/** The hash of the bytes of a canvas: its `sourceHash` (section "The source of a canvas"). */
export function canvasSourceHash(bytes: Uint8Array): string {
    return bytesHash(bytes)
}
