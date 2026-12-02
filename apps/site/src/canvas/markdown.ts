import { SITE_NAME } from '../site.ts'
import { plainText } from '../llms.ts'
import type { Canvas, CanvasEdge, CanvasNode, FileNode, LinkNode, TextNode } from './cleaned.ts'
import { readingOrder } from './layout.ts'
import { EMPTY_CARD, NOT_PUBLISHED } from './render.ts'

// The Markdown form of a canvas (issue 172, D17, business rule 18; point 8
// of "The build" in the canonical form). The build makes it from the shown
// canvas, in the same step as the page and with the names of its cards, so
// it shows what the page shows: the cards in the reading order, a group as a
// heading, a withheld card as its two words, then each edge as a line.

/** The name of a card whose name has no text, in an edge line. */
export const UNTITLED_CARD = 'An untitled card'

/** The most characters of the name of a card in an edge line. */
export const EDGE_NAME_LIMIT = 80

/** What the Markdown form shows of a text, file or link card. */
export interface MarkdownCard {
    /** Its name: the one of its "Leads to" line on the page. */
    readonly title: string
    /** Its Markdown block. */
    readonly markdown: string
}

export interface CanvasMarkdownPage {
    /** The name of the canvas. */
    readonly title: string
    /** The absolute URL of its page. */
    readonly url: string
    readonly cardOf: (node: TextNode | FileNode | LinkNode) => MarkdownCard
}

function isEmptyText(node: CanvasNode): boolean {
    return node.type === 'text' && node.text.trim() === ''
}

/** A text on one line. */
function oneLine(text: string): string {
    return text.replace(/\s+/gu, ' ').trim()
}

/** The name of a card in an edge line: on one line, cut, and never a link or a code span. */
function edgeName(text: string): string {
    const line = oneLine(text)
    // Characters are code points, as the canonical form counts them.
    const signs = Array.from(line)
    const cut =
        signs.length > EDGE_NAME_LIMIT ? `${signs.slice(0, EDGE_NAME_LIMIT - 1).join('')}…` : line
    return plainText(cut === '' ? UNTITLED_CARD : cut)
}

/** The arrow of an edge: an arrow at the end by default, none at the start. */
function arrowOf(edge: CanvasEdge): string {
    const from = edge.fromEnd === 'arrow'
    const to = (edge.toEnd ?? 'arrow') === 'arrow'
    return from ? (to ? '<->' : '<-') : to ? '->' : '--'
}

/**
 * The address of a link card as one Markdown link, for every address that
 * the build shows: the destination always between `<` and `>`, each `<`,
 * `>` and white space character percent-encoded (the same address for a
 * browser), and each backslash escaped, so a `\(` or a `)` never ends the
 * link and the reader gets the address back.
 */
export function addressLink(host: string, url: string): string {
    const destination = url
        .replaceAll('<', '%3C')
        .replaceAll('>', '%3E')
        .replace(/\s/gu, (sign) => encodeURIComponent(sign))
        .replaceAll('\\', '\\\\')
    return `[${plainText(host)}](<${destination}>)`
}

/** The Markdown form of a canvas that the build shows. */
export function canvasMarkdown(canvas: Canvas, page: CanvasMarkdownPage): string {
    const reading = readingOrder(canvas.nodes)
    const cards = new Map<string, MarkdownCard>()
    for (const node of reading) {
        if (
            (node.type === 'text' || node.type === 'file' || node.type === 'link') &&
            !isEmptyText(node)
        ) {
            cards.set(node.id, page.cardOf(node))
        }
    }
    const titleOf = (node: CanvasNode): string => {
        if (node.type === 'withheld') return NOT_PUBLISHED
        if (node.type === 'group') return node.label ?? ''
        if (isEmptyText(node)) return EMPTY_CARD
        return cards.get(node.id)?.title ?? ''
    }
    const named = new Set(canvas.edges.flatMap((edge) => [edge.fromNode, edge.toNode]))
    const blocks: string[] = [
        `# ${plainText(page.title)}`,
        `> A canvas of ${SITE_NAME}: its cards in the reading order, each group as a heading, then its edges. Its page: ${page.url}`
    ]
    for (const node of reading) {
        if (node.type === 'group') {
            const label = oneLine(node.label ?? '')
            if (label !== '') blocks.push(`## ${plainText(label)}`)
        } else if (node.type === 'withheld') {
            blocks.push(NOT_PUBLISHED)
        } else if (isEmptyText(node)) {
            if (named.has(node.id)) blocks.push(EMPTY_CARD)
        } else {
            const block = cards.get(node.id)?.markdown.replace(/^\n+/u, '').trimEnd() ?? ''
            if (block !== '') blocks.push(block)
        }
    }
    const byId = new Map(canvas.nodes.map((node) => [node.id, node]))
    const edges = canvas.edges.flatMap((edge) => {
        const from = byId.get(edge.fromNode)
        const to = byId.get(edge.toNode)
        if (from === undefined || to === undefined) return []
        const label = oneLine(edge.label ?? '')
        return [
            `- ${edgeName(titleOf(from))} ${arrowOf(edge)} ${edgeName(titleOf(to))}${label === '' ? '' : `: ${plainText(label)}`}`
        ]
    })
    if (edges.length > 0) blocks.push('## Edges', edges.join('\n'))
    return `${blocks.join('\n\n')}\n`
}
