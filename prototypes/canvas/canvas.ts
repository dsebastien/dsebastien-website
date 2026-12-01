// A canvas of the vault (JSON Canvas 1.0, https://jsoncanvas.org/spec/1.0/),
// read at the boundary, and the filter that takes out of it what must not
// be shown. Prototype of issue 82: the names are not final.
//
// The reader keeps only what it knows (an allow list of kinds and of keys):
// a key that a plugin of Obsidian adds, or a kind of node of a later version,
// never leaves with the canvas. A node or an edge that it cannot read is
// left out; the canvas still shows.

export type Side = 'top' | 'right' | 'bottom' | 'left'
export type End = 'none' | 'arrow'
export type BackgroundStyle = 'cover' | 'ratio' | 'repeat'

/** The place and the size of a node, in the pixels of the canvas. */
export interface Box {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
}

interface NodeBase extends Box {
    readonly id: string
    /** A preset (`1` to `6`) or `#` and six small hexadecimal digits. */
    readonly color?: string
}

/** A text card: Markdown, as a note. */
export interface TextNode extends NodeBase {
    readonly type: 'text'
    readonly text: string
}

/** A file card: a note, an image or another file of the vault, by its vault path. */
export interface FileNode extends NodeBase {
    readonly type: 'file'
    readonly file: string
    /** A heading or a block of the note: it starts with `#`. */
    readonly subpath?: string
}

/** A link card: an address of the web. */
export interface LinkNode extends NodeBase {
    readonly type: 'link'
    readonly url: string
}

/** A group: a frame around other nodes. */
export interface GroupNode extends NodeBase {
    readonly type: 'group'
    readonly label?: string
    /** The vault path of the image behind the group. */
    readonly background?: string
    readonly backgroundStyle?: BackgroundStyle
}

/**
 * A file card whose file is not shown: its box and its color, and nothing of
 * the file. It is no kind of JSON Canvas: it is what the filter writes.
 */
export interface WithheldNode extends NodeBase {
    readonly type: 'withheld'
}

export type CanvasNode = TextNode | FileNode | LinkNode | GroupNode | WithheldNode

export interface CanvasEdge {
    readonly id: string
    readonly fromNode: string
    readonly fromSide?: Side
    readonly fromEnd?: End
    readonly toNode: string
    readonly toSide?: Side
    readonly toEnd?: End
    readonly color?: string
    readonly label?: string
}

export interface Canvas {
    readonly nodes: readonly CanvasNode[]
    readonly edges: readonly CanvasEdge[]
}

const SIDES: readonly Side[] = ['top', 'right', 'bottom', 'left']
const ENDS: readonly End[] = ['none', 'arrow']
const BACKGROUND_STYLES: readonly BackgroundStyle[] = ['cover', 'ratio', 'repeat']
const PRESET = /^[1-6]$/u
const HEX = /^#[0-9a-f]{6}$/u

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function textOf(value: unknown): string | undefined {
    return typeof value === 'string' ? value : undefined
}

function colorOf(value: unknown): string | undefined {
    const color = textOf(value)?.toLowerCase()
    return color !== undefined && (PRESET.test(color) || HEX.test(color)) ? color : undefined
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
    return allowed.find((each) => each === value)
}

/** The box of a node, or `undefined` when a number is missing or the node has no size. */
function boxOf(node: Record<string, unknown>): Box | undefined {
    const { x, y, width, height } = node
    if (
        typeof x !== 'number' ||
        typeof y !== 'number' ||
        typeof width !== 'number' ||
        typeof height !== 'number' ||
        ![x, y, width, height].every(Number.isFinite)
    ) {
        return undefined
    }
    // `+ 0`: no negative zero, which JSON writes as `0` and a test tells apart.
    const box = {
        x: Math.round(x) + 0,
        y: Math.round(y) + 0,
        width: Math.round(width),
        height: Math.round(height)
    }
    return box.width > 0 && box.height > 0 ? box : undefined
}

function readNode(value: unknown): CanvasNode | undefined {
    if (!isRecord(value)) return undefined
    const id = textOf(value['id'])
    const box = boxOf(value)
    if (id === undefined || id === '' || box === undefined) return undefined
    const color = colorOf(value['color'])
    const base = { id, ...box, ...(color === undefined ? {} : { color }) }
    switch (value['type']) {
        case 'text': {
            const text = textOf(value['text'])
            return text === undefined ? undefined : { type: 'text', text, ...base }
        }
        case 'file': {
            const file = textOf(value['file'])
            const subpath = textOf(value['subpath'])
            if (file === undefined || file === '') return undefined
            return {
                type: 'file',
                file,
                ...(subpath?.startsWith('#') === true ? { subpath } : {}),
                ...base
            }
        }
        case 'link': {
            const url = textOf(value['url'])
            return url === undefined ? undefined : { type: 'link', url, ...base }
        }
        case 'group': {
            const label = textOf(value['label'])
            const background = textOf(value['background'])
            const style = oneOf(value['backgroundStyle'], BACKGROUND_STYLES)
            return {
                type: 'group',
                ...(label === undefined || label === '' ? {} : { label }),
                ...(background === undefined || background === ''
                    ? {}
                    : { background, ...(style === undefined ? {} : { backgroundStyle: style }) }),
                ...base
            }
        }
        case 'withheld':
            return { type: 'withheld', ...base }
        default:
            return undefined
    }
}

function readEdge(value: unknown, nodes: ReadonlySet<string>): CanvasEdge | undefined {
    if (!isRecord(value)) return undefined
    const id = textOf(value['id'])
    const fromNode = textOf(value['fromNode'])
    const toNode = textOf(value['toNode'])
    if (
        id === undefined ||
        fromNode === undefined ||
        toNode === undefined ||
        !nodes.has(fromNode) ||
        !nodes.has(toNode)
    ) {
        return undefined
    }
    const fromSide = oneOf(value['fromSide'], SIDES)
    const fromEnd = oneOf(value['fromEnd'], ENDS)
    const toSide = oneOf(value['toSide'], SIDES)
    const toEnd = oneOf(value['toEnd'], ENDS)
    const color = colorOf(value['color'])
    const label = textOf(value['label'])
    return {
        id,
        fromNode,
        ...(fromSide === undefined ? {} : { fromSide }),
        ...(fromEnd === undefined ? {} : { fromEnd }),
        toNode,
        ...(toSide === undefined ? {} : { toSide }),
        ...(toEnd === undefined ? {} : { toEnd }),
        ...(color === undefined ? {} : { color }),
        ...(label === undefined || label === '' ? {} : { label })
    }
}

/**
 * Reads the text of a canvas file. The nodes keep their order: the first one
 * is the lowest (JSON Canvas 1.0).
 *
 * @throws when the text is not JSON, or not an object whose `nodes` and `edges` are lists
 */
export function readCanvas(text: string): Canvas {
    let data: unknown
    try {
        data = JSON.parse(text)
    } catch {
        throw new Error('the canvas is not JSON')
    }
    const nodesData: unknown = isRecord(data) ? (data['nodes'] ?? []) : undefined
    const edgesData: unknown = isRecord(data) ? (data['edges'] ?? []) : undefined
    if (!Array.isArray(nodesData) || !Array.isArray(edgesData)) {
        throw new Error('the text is not a canvas: no object with a list of nodes and of edges')
    }
    const nodes: CanvasNode[] = []
    const ids = new Set<string>()
    for (const value of nodesData) {
        const node = readNode(value)
        if (node !== undefined && !ids.has(node.id)) {
            ids.add(node.id)
            nodes.push(node)
        }
    }
    const edges: CanvasEdge[] = []
    for (const value of edgesData) {
        const edge = readEdge(value, ids)
        if (edge !== undefined) edges.push(edge)
    }
    return { nodes, edges }
}

/**
 * The canvas without what must not be shown (business rule 5, R45): a file
 * card whose file is not shown becomes a card with its box and its color
 * only, and a group loses an image that is not shown. No path, no heading
 * and no text of such a file is left. Text cards, link cards and edges stay:
 * they are the text of the canvas itself.
 *
 * The publishing tool and the build would both run it (the design note says
 * why): the tool on what leaves the vault, the build on the state of each
 * build.
 *
 * @param isShown true for the vault path of a file that may show: a published note, or an attachment
 */
export function shownCanvas(canvas: Canvas, isShown: (vaultPath: string) => boolean): Canvas {
    const nodes = canvas.nodes.map((node): CanvasNode => {
        if (node.type === 'file' && !isShown(node.file)) {
            const { id, x, y, width, height, color } = node
            return {
                id,
                type: 'withheld',
                x,
                y,
                width,
                height,
                ...(color === undefined ? {} : { color })
            }
        }
        if (node.type === 'group' && node.background !== undefined && !isShown(node.background)) {
            const { background: _background, backgroundStyle: _style, ...group } = node
            return group
        }
        return node
    })
    return { nodes, edges: canvas.edges }
}
