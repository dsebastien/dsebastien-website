import type { Element, ElementContent, Root, RootContent } from 'hast'

// The one rule of every text that the build reads from the HTML of a note
// (issue 166, point 11 of "The build" of the canonical form): the board of an
// embed of a canvas is no text of the note. The titles of its cards, the
// names of its groups, the labels of its edges, its chips and its link stay
// out of the description, the share data, the line in `llms.txt`, the text of
// a heading and the count of the own words of the note, wherever the embed
// stands (a paragraph, a list item, a quote, a footnote).

/** The property of the element of the embed of a canvas (`data-cv-embed`). */
export const CANVAS_EMBED = 'dataCvEmbed'

/** True for a node whose words are no text of the note: the board of an embed of a canvas. */
export function isOutsideText(node: Root | RootContent | ElementContent): boolean {
    return node.type === 'element' && node.properties[CANVAS_EMBED] !== undefined
}

/** A copy of an element without the nodes of {@link isOutsideText}, at every depth. */
export function textPartOf(element: Element): Element {
    const kept = (nodes: readonly ElementContent[]): ElementContent[] =>
        nodes
            .filter((node) => !isOutsideText(node))
            .map((node) =>
                node.type === 'element' ? { ...node, children: kept(node.children) } : node
            )
    return { ...element, children: kept(element.children) }
}
