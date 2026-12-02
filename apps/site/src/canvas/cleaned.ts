import { isWebAddress } from '../../../plugin/src/publishing/canvas.ts'

// The cleaned canvas as the build reads it (issue 165, R129, D5). The tool
// writes it (section "The cleaned canvas" of the canonical form), so the
// build reads it strictly: any other form stops the build, with a message
// that names no text of the canvas. Then the build filters it again on the
// state of its own manifest (section "The build"): the store is rewritten at
// each removal, and this filter is the second guard, for a store that is
// stale.

/** The place and the size of a node, in the units of the canvas. */
export interface Box {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
}

interface NodeBase extends Box {
    readonly id: string
    readonly color?: string
}

export interface TextNode extends NodeBase {
    readonly type: 'text'
    readonly text: string
}

export interface FileNode extends NodeBase {
    readonly type: 'file'
    readonly file: string
    readonly subpath?: string
}

export interface LinkNode extends NodeBase {
    readonly type: 'link'
    readonly url: string
}

/** The styles of the image behind a group (issue 179). */
export type BackgroundStyle = 'cover' | 'ratio' | 'repeat'

export interface GroupNode extends NodeBase {
    readonly type: 'group'
    readonly label?: string
    /** The vault path of the image behind the group: an attachment of the canvas (issue 179). */
    readonly background?: string
    readonly backgroundStyle?: BackgroundStyle
}

/** A card whose note or address is not shown: its box alone (business rule 5). */
export interface WithheldNode extends NodeBase {
    readonly type: 'withheld'
}

export type CanvasNode = TextNode | FileNode | LinkNode | GroupNode | WithheldNode

export type Side = 'top' | 'right' | 'bottom' | 'left'
export type End = 'none' | 'arrow'

export interface CanvasEdge {
    readonly id: string
    readonly fromNode: string
    readonly toNode: string
    readonly fromSide?: Side
    readonly toSide?: Side
    readonly fromEnd?: End
    readonly toEnd?: End
    readonly label?: string
    readonly color?: string
}

export interface Canvas {
    /** The nodes in the order of the file: the first one is the lowest layer. */
    readonly nodes: readonly CanvasNode[]
    readonly edges: readonly CanvasEdge[]
}

const SIDES: readonly string[] = ['top', 'right', 'bottom', 'left']
const ENDS: readonly string[] = ['none', 'arrow']
const BACKGROUND_STYLES: readonly string[] = ['cover', 'ratio', 'repeat']

/** The keys of each kind of node beside `id`, `type`, the box and `color`. */
const KIND_KEYS: Readonly<Record<string, { required: string[]; optional: string[] }>> = {
    text: { required: ['text'], optional: [] },
    file: { required: ['file'], optional: ['subpath'] },
    link: { required: ['url'], optional: [] },
    group: { required: [], optional: ['label', 'background', 'backgroundStyle'] },
    withheld: { required: [], optional: [] }
}

const BOX_KEYS = ['x', 'y', 'width', 'height'] as const

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isWhole(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value)
}

class NotACleanedCanvas extends Error {
    constructor(what: string) {
        super(`${what} is not a cleaned canvas`)
    }
}

function nodeOf(value: unknown, what: string): CanvasNode {
    if (!isRecord(value) || typeof value['type'] !== 'string' || typeof value['id'] !== 'string') {
        throw new NotACleanedCanvas(what)
    }
    // An own key only: a `type` such as `constructor` or `__proto__` is no kind.
    const kind = Object.hasOwn(KIND_KEYS, value['type']) ? KIND_KEYS[value['type']] : undefined
    if (kind === undefined) {
        throw new NotACleanedCanvas(what)
    }
    const allowed = new Set([
        'id',
        'type',
        'color',
        ...BOX_KEYS,
        ...kind.required,
        ...kind.optional
    ])
    for (const key of Object.keys(value)) {
        if (!allowed.has(key)) throw new NotACleanedCanvas(what)
    }
    for (const key of BOX_KEYS) {
        if (!isWhole(value[key])) throw new NotACleanedCanvas(what)
    }
    for (const key of kind.required) {
        if (typeof value[key] !== 'string') throw new NotACleanedCanvas(what)
    }
    for (const key of ['color', ...kind.optional]) {
        if (Object.hasOwn(value, key) && typeof value[key] !== 'string')
            throw new NotACleanedCanvas(what)
    }
    // The style of the image of a group: one of three, and never with no image.
    if (
        Object.hasOwn(value, 'backgroundStyle') &&
        (!BACKGROUND_STYLES.includes(value['backgroundStyle'] as string) ||
            !Object.hasOwn(value, 'background'))
    ) {
        throw new NotACleanedCanvas(what)
    }
    return value as unknown as CanvasNode
}

function edgeOf(value: unknown, ids: ReadonlySet<string>, what: string): CanvasEdge {
    const keys = [
        'id',
        'fromNode',
        'toNode',
        'fromSide',
        'toSide',
        'fromEnd',
        'toEnd',
        'label',
        'color'
    ]
    if (
        !isRecord(value) ||
        Object.keys(value).some((key) => !keys.includes(key)) ||
        typeof value['id'] !== 'string' ||
        typeof value['fromNode'] !== 'string' ||
        typeof value['toNode'] !== 'string' ||
        !ids.has(value['fromNode']) ||
        !ids.has(value['toNode'])
    ) {
        throw new NotACleanedCanvas(what)
    }
    const isOneOf = (key: string, values: readonly string[]): boolean =>
        !Object.hasOwn(value, key) ||
        (typeof value[key] === 'string' && values.includes(value[key]))
    const isText = (key: string): boolean =>
        !Object.hasOwn(value, key) || typeof value[key] === 'string'
    if (
        !isOneOf('fromSide', SIDES) ||
        !isOneOf('toSide', SIDES) ||
        !isOneOf('fromEnd', ENDS) ||
        !isOneOf('toEnd', ENDS) ||
        !isText('label') ||
        !isText('color')
    ) {
        throw new NotACleanedCanvas(what)
    }
    return value as unknown as CanvasEdge
}

/**
 * Reads the text of a stored cleaned canvas.
 *
 * @param what the name of the canvas in the message, never its text
 * @throws when the text is not in the form that the tool writes
 */
export function readCleanedCanvas(text: string, what = 'a stored canvas'): Canvas {
    let value: unknown
    try {
        value = JSON.parse(text)
    } catch {
        throw new NotACleanedCanvas(what)
    }
    if (
        !isRecord(value) ||
        Object.keys(value).some((key) => key !== 'nodes' && key !== 'edges') ||
        !Array.isArray(value['nodes']) ||
        !Array.isArray(value['edges'])
    ) {
        throw new NotACleanedCanvas(what)
    }
    const nodes = (value['nodes'] as unknown[]).map((node) => nodeOf(node, what))
    const ids = new Set(nodes.map((node) => node.id))
    const edges = (value['edges'] as unknown[]).map((edge) => edgeOf(edge, ids, what))
    return { nodes, edges }
}

/** The withheld card of a node: its id, its box and its color, and nothing else. */
export function withheld(node: CanvasNode): WithheldNode {
    return {
        ...(node.color === undefined ? {} : { color: node.color }),
        height: node.height,
        id: node.id,
        type: 'withheld',
        width: node.width,
        x: node.x,
        y: node.y
    }
}

/**
 * The canvas that this build shows: a file card stays only when `isShown`
 * says that the manifest of this build has its file (a published note or
 * canvas, or an attachment of the canvas), and a link card only when its
 * address is one that the tool shows; every other one becomes a withheld
 * card. A group keeps its image only when `isShownImage` says that it is an
 * image that the canvas has as an attachment (issue 179); with no such
 * answer, no group has an image. The edges stay: they are text of the canvas
 * itself.
 */
export function shownCanvas(
    canvas: Canvas,
    isShown: (file: string) => boolean,
    isShownImage: (file: string) => boolean = () => false
): Canvas {
    return {
        nodes: canvas.nodes.map((node) => {
            if (node.type === 'file' && !isShown(node.file)) return withheld(node)
            if (node.type === 'link' && !isWebAddress(node.url)) return withheld(node)
            if (
                node.type === 'group' &&
                node.background !== undefined &&
                !isShownImage(node.background)
            ) {
                const { background: _background, backgroundStyle: _style, ...group } = node
                return group
            }
            return node
        }),
        edges: canvas.edges
    }
}
