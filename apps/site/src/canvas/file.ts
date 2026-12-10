import type { Canvas, CanvasEdge, CanvasNode, FileNode, GroupNode } from './cleaned.ts'

// The file of a canvas to download (issue 189, decisions of the author of
// 2026-12-10): JSON Canvas 1.0, from the canvas that the page of this build
// shows (the shown canvas of `canvas-pages.ts`, filtered again on the
// manifest of the build, with the text cards that show as a chip), never
// from the file of the vault and never from the stored cleaned canvas as it
// is. A withheld card is left out with its edges, so the file holds no trace
// of it; a card of a published note, of a published canvas or of an
// attachment of the canvas is a link card to its address on the site; a
// text card keeps its text as it is written, as the Markdown form does
// (ADR 0011); a group keeps the image behind it as the address of the image
// on the site, when the page shows it.

/** What the file of a canvas needs to know of the build. */
export interface CanvasFileSite {
    /**
     * The absolute address on the site of the file of a file card that the
     * page shows: the page of a published note or canvas, or an attachment of
     * the canvas. `undefined` leaves the card out.
     */
    addressOf(node: FileNode): string | undefined
    /** The absolute address on the site of the image behind a group that the page shows. */
    imageOf(file: string): string | undefined
}

/** The box and the color of a node, in the order of the keys of Obsidian. */
function boxOf(node: CanvasNode): Record<string, number | string> {
    return {
        x: node.x,
        y: node.y,
        width: node.width,
        height: node.height,
        ...(node.color === undefined ? {} : { color: node.color })
    }
}

function groupOf(node: GroupNode, site: CanvasFileSite): Record<string, unknown> {
    const image = node.background === undefined ? undefined : site.imageOf(node.background)
    return {
        id: node.id,
        type: 'group',
        ...(node.label === undefined ? {} : { label: node.label }),
        ...(image === undefined
            ? {}
            : {
                  background: image,
                  ...(node.backgroundStyle === undefined
                      ? {}
                      : { backgroundStyle: node.backgroundStyle })
              }),
        ...boxOf(node)
    }
}

/** The node of the file for a node of the shown canvas, or `undefined` when it is left out. */
function nodeOf(node: CanvasNode, site: CanvasFileSite): Record<string, unknown> | undefined {
    switch (node.type) {
        case 'withheld':
            return undefined
        case 'text':
            return { id: node.id, type: 'text', text: node.text, ...boxOf(node) }
        case 'link':
            return { id: node.id, type: 'link', url: node.url, ...boxOf(node) }
        case 'group':
            return groupOf(node, site)
        case 'file': {
            const url = site.addressOf(node)
            return url === undefined
                ? undefined
                : { id: node.id, type: 'link', url, ...boxOf(node) }
        }
    }
}

/** The keys of an edge, in the order of Obsidian. */
const EDGE_KEYS = [
    'id',
    'fromNode',
    'fromSide',
    'fromEnd',
    'toNode',
    'toSide',
    'toEnd',
    'color',
    'label'
] as const

/** The edge of the file, with its keys in the order of Obsidian. */
function edgeOf(edge: CanvasEdge): Record<string, string> {
    const written: Record<string, string> = {}
    for (const key of EDGE_KEYS) {
        const value = edge[key]
        if (value !== undefined) written[key] = value
    }
    return written
}

/**
 * The text of the file of a canvas: JSON Canvas 1.0, with tabs, as Obsidian
 * writes it, and a line feed at the end. The nodes keep the order of the
 * file (the first one is the lowest layer), the edges too; an edge whose end
 * is left out is left out.
 */
export function canvasFileText(canvas: Canvas, site: CanvasFileSite): string {
    const nodes: Record<string, unknown>[] = []
    const kept = new Set<string>()
    for (const node of canvas.nodes) {
        const written = nodeOf(node, site)
        if (written === undefined) continue
        nodes.push(written)
        kept.add(node.id)
    }
    const edges = canvas.edges
        .filter((edge) => kept.has(edge.fromNode) && kept.has(edge.toNode))
        .map(edgeOf)
    return `${JSON.stringify({ nodes, edges }, null, '\t')}\n`
}
