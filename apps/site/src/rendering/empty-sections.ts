import type { Element, ElementContent, Root } from 'hast'

// The empty sections of a note (PAGE-15, issue 297): a heading with nothing
// under it, such as the "References" that a template of the vault wrote and
// the author never filled. The page and its outline leave it out, for every
// note type. The Markdown form of the note keeps it: it is the note as the
// author wrote it.

type PageNode = Root['children'][number] | ElementContent

/**
 * The elements that show nothing by themselves: their content decides. Any
 * other element (an image, a player, a diagram, a card, a rule of its own) is
 * content, so a new kind of block is never lost.
 */
const FRAMES: ReadonlySet<string> = new Set([
    'p',
    'ul',
    'ol',
    'li',
    'br',
    'hr',
    'input',
    'blockquote',
    'strong',
    'em',
    'span'
])

/** True when the nodes show nothing to a reader: white space, line breaks, a lone marker of a list. */
function showsNothing(nodes: readonly PageNode[]): boolean {
    return nodes.every((node) => {
        if (node.type === 'text') return node.value.trim() === ''
        if (node.type !== 'element') return true
        return FRAMES.has(node.tagName) && showsNothing(node.children)
    })
}

/** The level of a heading, or `undefined` for any other node. */
function levelOf(node: PageNode): number | undefined {
    const level = node.type === 'element' ? /^h([1-6])$/u.exec(node.tagName) : null
    return level === null ? undefined : Number(level[1])
}

/** True for a heading that says more than its words: a link or an image is content of its own. */
function holdsContent(node: PageNode): boolean {
    return (
        node.type === 'element' &&
        node.children.some(
            (child) =>
                child.type === 'element' &&
                (child.tagName === 'a' || child.tagName === 'img' || holdsContent(child))
        )
    )
}

function isNoteEmbed(node: PageNode): node is Element {
    if (node.type !== 'element' || node.tagName !== 'div') return false
    const classes = node.properties['className']
    return Array.isArray(classes) && classes.includes('note-embed')
}

/**
 * The nodes without their empty sections. A section goes from its heading to
 * the next heading; a heading over a lower one that stays is not empty, so
 * the walk goes from the end to the start. An embedded note follows the same
 * rule. Two guards keep a page from going blank (the author, issue 297): an
 * H1 always stays, and a text that would have nothing left stays as it is.
 */
export function withoutEmptySections<T extends PageNode>(nodes: readonly T[]): T[] {
    const kept: T[] = []
    // The nodes of the section that the walk is in, and the level of the
    // heading that stays right after it.
    let section: T[] = []
    let next: number | undefined
    for (const node of nodes.toReversed()) {
        if (isNoteEmbed(node)) {
            node.children = withoutEmptySections(node.children)
        }
        section.push(node)
        const level = levelOf(node)
        if (level === undefined) continue
        if (
            level === 1 ||
            holdsContent(node) ||
            !showsNothing(section.slice(0, -1)) ||
            (next !== undefined && next > level)
        ) {
            kept.push(...section)
            next = level
        }
        section = []
    }
    kept.push(...section)
    return showsNothing(kept) ? [...nodes] : kept.toReversed()
}
