import type { Element, ElementContent } from 'hast'
import { fromHtml } from 'hast-util-from-html'
import { toHtml } from 'hast-util-to-html'
import { imageVariants, variantPath } from '@dsebastien-website/resolver'
import type {
    Box,
    Canvas,
    CanvasEdge,
    CanvasNode,
    FileNode,
    GroupNode,
    LinkNode,
    TextNode
} from './cleaned.ts'
import {
    arrowHead,
    chipBox,
    drawingOrder,
    edgePath,
    frameOf,
    GROUP_NAME,
    groupNameSize,
    holds,
    largestFirst,
    readingOrder,
    titleLines
} from './layout.ts'

// The HTML of the page of a canvas, with no script (issue 165, D11): one
// board (an SVG whose every place is an attribute, with the cards as HTML in
// `foreignObject`) and the list of the same cards in the reading order (D12).
// The page holds no `style` attribute: the policy of the pages refuses one.
//
// The look (R133): the rules are in the one CSS file of the site
// (`components.css`): the list on a narrow screen, the board from the medium
// one, and two radio buttons before them that choose one with no script; the
// form that is not shown is `display: none`, so a screen reader meets one.
// The board is as wide as its column and never wider. Its cards hold their
// links, as the text of a note (`data-note-body`, R95): a drag from a link
// moves the board and a click opens it (issue 167, D28). A preset color is a
// class of a token (`cv-c1` to `cv-c6`); a hexadecimal color is an
// attribute of SVG (point 6 of the issue).
//
// The gestures (issue 167): under the picture, a bar of four buttons (zoom
// out, zoom in, the whole canvas, full screen), hidden until the script of
// the page shows it (`board-loader.ts`): with no script it could do nothing.
// The picture and its bar are in one box that goes full screen, with the
// rules of the full screen of a graph (`local-graph-view`, R122).

/** The words of the chip of a withheld card (D6, business rule 5): they name nothing. */
export const NOT_PUBLISHED = 'Not published'

/** The name of a card with no text that an edge names, in the list (D25). */
export const EMPTY_CARD = 'An empty card'

/** What a card shows: its title (for the list and the edges) and its HTML. */
export interface ShownCard {
    readonly title: string
    /** HTML that the page step made: links of this build only. */
    readonly html: string
}

/** The card of a text, file or link node. */
export type CardOf = (node: TextNode | FileNode | LinkNode) => ShownCard

/** The image behind a group, as the manifest of this build has it (issue 179). */
export interface GroupImage {
    /** The hashed URL of the file. */
    readonly url: string
    /** The name of the file, which gives its kind. */
    readonly name: string
    readonly width?: number
    readonly height?: number
}

export interface CanvasPage {
    /** The name of the canvas. */
    readonly title: string
    readonly cardOf: CardOf
    /** The image behind a group, by its vault path; none draws no image. */
    readonly imageOf?: (file: string) => GroupImage | undefined
}

/** A text as the content of an element or the value of an attribute. */
export function escaped(text: string): string {
    return text
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
}

/** A hexadecimal color of JSON Canvas, as an attribute; `undefined` for a preset or any other text. */
function hexColor(color: string | undefined): string | undefined {
    return color !== undefined && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/iu.test(color) ? color : undefined
}

/** The HTML of a card with no id: the board and the list both hold it. */
function withoutIds(html: string): string {
    return html.replace(/\sid="[^"]*"/gu, '')
}

/** The classes of an element. */
function classesOf(element: Element): string[] {
    const classes = element.properties['className']
    return Array.isArray(classes) ? classes.map(String) : []
}

/**
 * True for the footnotes of a note: their list, and the mark of a footnote
 * (a `sup` that holds a link to it). With no id, the mark leads nowhere,
 * and the browser can raise it only by a position.
 */
function isFootnotes(element: Element): boolean {
    if (element.tagName === 'section') return element.properties['dataFootnotes'] !== undefined
    if (element.tagName !== 'sup') return false
    const holds = (nodes: ElementContent[]): boolean =>
        nodes.some(
            (node) =>
                node.type === 'element' &&
                ((node.tagName === 'a' && node.properties['dataFootnoteRef'] !== undefined) ||
                    holds(node.children))
        )
    return holds(element.children)
}

/**
 * A class that gives an element a layer of its own in WebKit, once its
 * prefixes (`md:`, `hover:`) and its `!` are taken away: a scroll box, a
 * z-index, an opacity, an isolation, a filter, a backdrop filter, a blend, a
 * `will-change`, a mask, columns, any arbitrary property (a clip path in brackets),
 * and the classes of the site whose rules make one (a scroll box, a z-index,
 * a clip, an animation of the opacity of the motion sheet).
 */
const LAYERED =
    /^-?(?:overflow(?:-[xy])?-(?:auto|scroll)|z-.+|opacity-.+|isolate|filter(?:-none)?|blur(?:-.+)?|brightness-.+|contrast-.+|drop-shadow(?:-.+)?|grayscale(?:-.+)?|hue-rotate-.+|invert(?:-.+)?|saturate-.+|sepia(?:-.+)?|backdrop-.+|(?:mix|bg)-blend-.+|will-change-.+|mask-.+|columns-.+|\[.+\]|motion-in|motion-image|properties-json|graph-card|graph-results|reader-panel|section-bar|site-header|newsletter-bar|skip-link|rail)$/u

function isLayered(name: string): boolean {
    return LAYERED.test(name.replace(/^(?:[^:[\]]+:|\[[^\]]*\]:)*!?/u, '').replace(/!$/u, ''))
}

/** A text for screen readers only: it would take a place in the text or show. */
function isHidden(classes: readonly string[]): boolean {
    return classes.includes('sr-only') || classes.includes('visually-hidden')
}

const NO_BREAK = ' '

/** A `br`, the end of a line of code on the board. */
const BREAK: Element = { type: 'element', tagName: 'br', properties: {}, children: [] }

/**
 * A block of code on the board: a `div` with the look of a block of code and
 * no scroll box, whose lines wrap. Each line ends with a `br`; a space at the
 * start of a line or after a space is a no-break space, and a tab goes to the
 * next stop of eight, so the code keeps its spaces and a long line breaks
 * between two words (or in a long word: the text of a note may break one).
 * The `code` element goes (it would get the look of code in a line); a token
 * of the highlighter keeps a class of the site where one gives its look.
 */
function codeOnBoard(pre: Element): Element {
    let column = 0
    let previous = '\n'
    const text = (value: string): ElementContent[] => {
        const parts: ElementContent[] = []
        let run = ''
        for (const character of value.replaceAll('\r', '')) {
            if (character === '\n') {
                if (run !== '') parts.push({ type: 'text', value: run })
                parts.push(structuredClone(BREAK))
                run = ''
                column = 0
                previous = '\n'
                continue
            }
            if (character === '\t') {
                const width = 8 - (column % 8)
                run += NO_BREAK.repeat(width)
                column += width
                previous = NO_BREAK
                continue
            }
            const space = character === ' ' && (previous === '\n' || previous === ' ')
            run += space ? NO_BREAK : character
            previous = space ? ' ' : character
            column += 1
        }
        if (run !== '') parts.push({ type: 'text', value: run })
        return parts
    }
    const walk = (nodes: ElementContent[]): ElementContent[] =>
        nodes.flatMap((node): ElementContent[] => {
            if (node.type === 'text') return text(node.value)
            if (node.type !== 'element') return [node]
            delete node.properties['id']
            node.children = walk(node.children)
            if (node.tagName === 'code') return node.children
            const classes = classesOf(node)
            if (classes.includes('token')) {
                const muted = ['comment', 'prolog', 'doctype', 'punctuation'].some((name) =>
                    classes.includes(name)
                )
                const strong = ['keyword', 'builtin', 'important', 'function'].some((name) =>
                    classes.includes(name)
                )
                node.properties['className'] = [
                    ...classes,
                    ...(muted ? ['text-muted'] : []),
                    ...(strong ? ['font-semibold'] : [])
                ]
            }
            return [node]
        })
    const children = walk(pre.children)
    for (let last = children.at(-1); last?.type === 'element' && last.tagName === 'br';) {
        children.pop()
        last = children.at(-1)
    }
    return {
        type: 'element',
        tagName: 'div',
        properties: {
            ...pre.properties,
            className: [
                ...classesOf(pre).filter((name) => !isLayered(name)),
                'rounded-card',
                'border',
                'border-border',
                'bg-well',
                'p-4',
                'font-mono',
                'text-base',
                'text-primary'
            ]
        },
        children
    }
}

/** The length of a run of letters after which a cell of a table on the board may break. */
const CELL_RUN = 10

const LETTERS = new Intl.Segmenter()

/** The text of a table on the board: a long word gets a place to break (`wbr`) every few letters. */
function breakable(nodes: ElementContent[]): ElementContent[] {
    return nodes.flatMap((node): ElementContent[] => {
        if (node.type === 'element') {
            node.children = breakable(node.children)
            return [node]
        }
        if (node.type !== 'text') return [node]
        const parts: ElementContent[] = []
        for (const piece of node.value.split(/(\S+)/u)) {
            if (piece === '') continue
            if (piece.length <= CELL_RUN || /\s/u.test(piece)) {
                parts.push({ type: 'text', value: piece })
                continue
            }
            // Whole characters as a reader sees them: a break never splits one.
            const letters = Array.from(LETTERS.segment(piece), (part) => part.segment)
            for (let at = 0; at < letters.length; at += CELL_RUN) {
                if (at > 0)
                    parts.push({ type: 'element', tagName: 'wbr', properties: {}, children: [] })
                parts.push({ type: 'text', value: letters.slice(at, at + CELL_RUN).join('') })
            }
        }
        return parts
    })
}

/**
 * The HTML of a card on the board, with no id. Nothing in it is positioned
 * (`components.css`, the rule of WebKit, point 9 of "The build" of the
 * canonical form), so the build leaves out of it what needs a position: the
 * play mark of a video card stays in the flow, under its still image, as on
 * a card with no image; the footnotes and a text for screen readers only
 * (`sr-only`, `visually-hidden`) go, as they would show at the baseline or in
 * the text. Raw HTML with the classes of a position stays, static. WebKit
 * also draws an element with a layer of its own outside its card, and the
 * main CSS file has no byte left (R133), so the build writes no such box
 * there: a block of code is a box with no scroll whose lines wrap; a table
 * clips (`overflow-hidden`, no layer) and its long words can break; a
 * `details` and its `summary` are `div` elements, so the content shows and no
 * animation of the opacity runs (the motion sheet); a class that makes a
 * layer goes (`isLayered`). The list holds all of it.
 */
export function onBoard(html: string): string {
    const tree = fromHtml(html, { fragment: true })
    const walk = (nodes: ElementContent[]): ElementContent[] =>
        nodes.flatMap((node): ElementContent[] => {
            if (node.type !== 'element') return [node]
            const classes = classesOf(node)
            if (isFootnotes(node) || isHidden(classes)) return []
            delete node.properties['id']
            // The marks of the board (`data-cv*`) are the board's alone. A video card has
            // no player here (`data-video-*`, issue 169): WebKit draws a frame outside its card.
            node.properties = Object.fromEntries(
                Object.entries(node.properties).filter(
                    ([name]) => !name.startsWith('dataCv') && !name.startsWith('dataVideo')
                )
            )
            if (node.tagName === 'pre') return [codeOnBoard(node)]
            const kept = classes.filter(
                (name) =>
                    !isLayered(name) &&
                    !(name === 'link-card-with-image' && classes.includes('link-card-video'))
            )
            if (kept.length === 0) delete node.properties['className']
            else if (kept.length !== classes.length) node.properties['className'] = kept
            if (node.tagName === 'details' || node.tagName === 'summary') {
                if (node.tagName === 'summary' && kept.length === 0) {
                    node.properties['className'] = ['font-semibold']
                }
                node.tagName = 'div'
                delete node.properties['open']
            }
            node.children = walk(node.children)
            if (node.tagName === 'table') {
                node.properties['className'] = [...kept, 'overflow-hidden']
                node.children = breakable(node.children)
            }
            return [node]
        })
    tree.children = walk(tree.children as ElementContent[])
    return toHtml(tree)
}

function isEmptyText(node: CanvasNode): boolean {
    return node.type === 'text' && node.text.trim() === ''
}

/** The paint of a line: its hexadecimal color, or the color of the text. */
function stroke(color: string | undefined): string {
    return hexColor(color) ?? 'currentColor'
}

/** The class of a preset color of JSON Canvas (`1` to `6`): a token of the theme; none for any other text. */
function colorClass(color: string | undefined): string {
    return color !== undefined && /^[1-6]$/u.test(color) ? ` class="cv-c${color}"` : ''
}

/**
 * The image behind a group (issue 179, D10): a pattern of the box of the
 * group, with the image in it, and a rectangle that it fills, under the frame
 * of the group. No class and no `foreignObject`: the fault of WebKit with a
 * layer of its own is a fault of HTML in a card. `cover` (also with no style)
 * fills the box and the box cuts the rest, `ratio` shows the whole image,
 * `repeat` draws it at its size again and again from the corner of the box;
 * with no size, a repeat is a cover. The address is the variant whose width
 * is the first at or above the width that the board draws, else the file.
 */
function groupImage(
    node: GroupNode,
    image: GroupImage,
    number: number
): { pattern: string; box: string } {
    const { width, height } = image
    const sized = width !== undefined && height !== undefined && width > 0 && height > 0
    const style = node.backgroundStyle === 'repeat' && !sized ? 'cover' : node.backgroundStyle
    const scaled = sized ? (node.height * width) / height : node.width
    const drawn =
        style === 'repeat'
            ? (width ?? node.width)
            : style === 'ratio'
              ? Math.min(node.width, scaled)
              : Math.max(node.width, scaled)
    const variant = sized
        ? imageVariants(image.name, width, height).find((one) => one.width >= drawn)
        : undefined
    const href = variant === undefined ? image.url : variantPath(image.url, variant.step)
    const id = `cv-bg-${String(number)}`
    const tile =
        style === 'repeat'
            ? { width: String(width), height: String(height), fit: '' }
            : {
                  width: String(node.width),
                  height: String(node.height),
                  fit: ` preserveAspectRatio="xMidYMid ${style === 'ratio' ? 'meet' : 'slice'}"`
              }
    const place = `x="${String(node.x)}" y="${String(node.y)}"`
    const pattern = `<pattern id="${id}" patternUnits="userSpaceOnUse" ${place} width="${tile.width}" height="${tile.height}"><image href="${escaped(href)}" width="${tile.width}" height="${tile.height}"${tile.fit}/></pattern>`
    const box = `<rect ${place} width="${String(node.width)}" height="${String(node.height)}" rx="12" fill="url(#${id})"/>`
    return { pattern, box }
}

/** The frame of a board, with room above it for the name of a group in the far view. */
function withNames(frame: Box, nodes: readonly CanvasNode[]): Box {
    let top = frame.y
    for (const node of nodes) {
        if (node.type !== 'group' || node.label === undefined || node.label === '') continue
        top = Math.min(top, node.y - Math.ceil(groupNameSize(node.label, node, frame) * 1.2))
    }
    return { ...frame, y: top, height: frame.height + frame.y - top }
}

/** The title of a card in the far view (D22): its name in large type, in the middle of its box. */
function titleText(title: string, box: Box): string {
    const shown = titleLines(title, box)
    if (shown === undefined) return ''
    const line = shown.size * 1.2
    const first = box.y + box.height / 2 - ((shown.lines.length - 1) * line) / 2
    const x = String(box.x + box.width / 2)
    const lines = shown.lines.map(
        (text, index) =>
            `<tspan x="${x}" y="${String(Math.round((first + index * line) * 100) / 100)}">${escaped(text)}</tspan>`
    )
    // One space between the lines, in the text: a screen reader hears the words apart.
    return `<text class="text-primary" font-size="${String(shown.size)}" font-weight="600" fill="currentColor" text-anchor="middle" dominant-baseline="central">${lines.join(' ')}</text>`
}

/**
 * The numbers of nodes for the light of the board (issues 176 and 306): the
 * place of each one among the groups, the cards and the chips of the board
 * (`data-cv-group`, `data-cv-card`, `data-cv-chip`), in the drawing order.
 * The number of a chip says no more than the chip, which the board draws.
 */
function numbersOf(drawn: readonly CanvasNode[]): (nodes: readonly CanvasNode[]) => string {
    const number = new Map(drawn.map((node, index) => [node, index]))
    return (nodes) => nodes.map((node) => String(number.get(node))).join(' ')
}

/** The value of the mark of a card on the board: its address, when it has one (issue 177). */
function mark(address: string | undefined): string {
    return address === undefined ? '' : `="${address}"`
}

/** The attribute that names the lines "Leads to" of a card, when it has some. */
function describedBy(id: string | undefined): string {
    return id === undefined ? '' : ` aria-describedby="${id}"`
}

/** The board: groups, then edges, then cards in the drawing order (D26). */
function board(
    canvas: Canvas,
    reading: readonly CanvasNode[],
    shown: ReadonlyMap<string, ShownCard>,
    page: CanvasPage
): string {
    const title = page.title
    let images = 0
    const nodesFrame = frameOf(canvas.nodes)
    const frame = withNames(nodesFrame, canvas.nodes)
    const byId = new Map(canvas.nodes.map((node) => [node.id, node]))
    // An edge of a withheld card ends on its chip (D6).
    const boxOf = (node: CanvasNode): CanvasNode | ReturnType<typeof chipBox> =>
        node.type === 'withheld' ? chipBox(node) : node
    const parts: string[] = []
    const groups = largestFirst(canvas.nodes.filter((node) => node.type === 'group'))
    const cards = drawingOrder(
        reading.filter((node) => node.type !== 'group'),
        canvas.nodes
    )
    const drawn = [...groups, ...cards]
    const numbers = numbersOf(drawn)
    for (const node of groups) {
        const image = node.background === undefined ? undefined : page.imageOf?.(node.background)
        let behind = ''
        if (image !== undefined) {
            images += 1
            const { pattern, box } = groupImage(node, image, images)
            parts.push(pattern)
            behind = box
        }
        // The group names what it holds, for its light; its whole box takes the pointer (issue 306).
        const held = drawn.filter((one) => holds(node, one))
        parts.push(
            `<g data-cv-group="${numbers(held)}">${behind}<rect x="${String(node.x)}" y="${String(node.y)}" width="${String(node.width)}" height="${String(node.height)}" rx="12" fill="none" pointer-events="all"${colorClass(node.color)} stroke="${stroke(node.color)}" stroke-width="2" stroke-dasharray="8 6"/>`
        )
        if (node.label !== undefined && node.label !== '') {
            // Near, the label above the group; far, its name as large as the group allows (D22).
            const size = groupNameSize(node.label, node, nodesFrame)
            parts.push(
                `<text x="${String(node.x)}" y="${String(node.y - 12)}" fill="currentColor" font-size="${String(GROUP_NAME)}" data-cv-near display="none">${escaped(node.label)}</text>`,
                `<text x="${String(node.x)}" y="${String(node.y - Math.round(size / 4))}" fill="currentColor" font-size="${String(size)}" font-weight="600" data-cv-far>${escaped(node.label)}</text>`
            )
        }
        parts.push('</g>')
    }
    const leads = leadsIdsOf(canvas, reading)
    const addresses = addressesOf(canvas, listedOf(canvas, reading))
    // An edge takes no pointer: under it are a card, a group or the ground (issue 306).
    const edges: string[] = []
    for (const edge of canvas.edges) {
        const from = byId.get(edge.fromNode)
        const to = byId.get(edge.toNode)
        if (from === undefined || to === undefined) continue
        const path = edgePath(boxOf(from), boxOf(to), edge.fromSide, edge.toSide)
        const paint = stroke(edge.color)
        edges.push(
            `<g data-cv-ends="${numbers([from, to])}"><g${colorClass(edge.color)}><path data-canvas-edge d="${path.d}" fill="none" stroke="${paint}" stroke-width="2"/>`
        )
        if ((edge.toEnd ?? 'arrow') === 'arrow') {
            edges.push(`<path d="${arrowHead(path.to, path.toSide)}" fill="${paint}"/>`)
        }
        if (edge.fromEnd === 'arrow') {
            edges.push(`<path d="${arrowHead(path.from, path.fromSide)}" fill="${paint}"/>`)
        }
        edges.push('</g>')
        if (edge.label !== undefined && edge.label !== '') {
            edges.push(
                `<text x="${String(path.middle.x)}" y="${String(path.middle.y)}" fill="currentColor" font-size="14" text-anchor="middle" dominant-baseline="central">${escaped(edge.label)}</text>`
            )
        }
        edges.push('</g>')
    }
    if (edges.length > 0) parts.push(`<g pointer-events="none">${edges.join('')}</g>`)
    for (const node of cards) {
        if (node.type === 'withheld') {
            const chip = chipBox(node)
            parts.push(
                `<g data-cv-chip><rect data-canvas-chip x="${String(chip.x)}" y="${String(chip.y)}" width="${String(chip.width)}" height="${String(chip.height)}" rx="${String(chip.height / 2)}" class="cv-chip"/>`,
                `<text x="${String(chip.x + chip.width / 2)}" y="${String(chip.y + chip.height / 2)}" fill="currentColor" font-size="14" text-anchor="middle" dominant-baseline="central">${NOT_PUBLISHED}</text></g>`
            )
            continue
        }
        const card = shown.get(node.id)
        const place = `x="${String(node.x)}" y="${String(node.y)}" width="${String(node.width)}" height="${String(node.height)}"`
        // The text of a card has no clip of its own: the `foreignObject` clips it,
        // and WebKit draws a card with a layer of its own at a wrong place (D11).
        // Far, the card is its title (D22); near, its text, which the script shows.
        parts.push(
            `<g data-cv-card${mark(addresses.get(node.id))}${describedBy(leads.get(node))}><foreignObject ${place} data-cv-near display="none"><div xmlns="http://www.w3.org/1999/xhtml" class="note-text h-full rounded-card bg-surface px-4 py-3 text-sm" data-note-body>${onBoard(card?.html ?? '')}</div></foreignObject>`,
            `<rect ${place} rx="8" fill="none"${colorClass(node.color)} stroke="${stroke(node.color)}" stroke-width="2"/>`,
            `<g data-cv-far><rect ${place} fill="transparent"/>${titleText(card === undefined || isEmptyText(node) ? '' : card.title, node)}</g></g>`
        )
    }
    const boxOfFrame = (one: Box): string =>
        `${String(one.x)} ${String(one.y)} ${String(one.width)} ${String(one.height)}`
    const box = boxOfFrame(frame)
    // A canvas of 400 cards is 400 stops of the keys: a link past the board, to its bar, shows on
    // focus. It shows and hides with the board (`cv-board`), outside it: Firefox starts a
    // selection of text on the board in a positioned link of the figure.
    return `<a class="cv-board skip-link" href="#cv-bar">Skip the board</a><figure class="cv-board mt-6" data-cv-board data-pagefind-ignore><div class="local-graph-view" data-cv-full><svg viewBox="${box}" width="100%" class="block w-full flex-1 overflow-hidden text-muted" role="group" aria-label="${escaped(`The board of ${title}`)}" data-cv-picture data-cv-frame="${boxOfFrame(nodesFrame)}">${parts.join('')}</svg>${controls()}${pictures()}<p class="cv-hint" aria-live="polite" data-cv-hint></p></div></figure>`
}

/** A button of the bar of a board, with its icon (the icons of the graphs). */
function button(name: string, data: string, icon: string): string {
    return `<button type="button" class="group button-quiet h-11 w-11 shrink-0 p-0" aria-label="${name}" title="${name}" ${data}><svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${icon}</svg></button>`
}

/** The bar of a board: hidden until the script of the page shows it, as with no script it could do nothing. */
function controls(): string {
    const buttons = [
        button('Zoom out', 'data-cv-zoom="out"', '<path d="M5 12h14"/>'),
        button('Zoom in', 'data-cv-zoom="in"', '<path d="M12 5v14M5 12h14"/>'),
        button(
            'Show the whole canvas',
            'data-cv-fit',
            '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6"/>'
        ),
        // A toggle with one name (R122): its icon follows `aria-pressed`.
        button(
            'Full screen',
            'data-cv-fullscreen aria-pressed="false"',
            '<path class="group-aria-pressed:hidden" d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/><path class="hidden group-aria-pressed:inline" d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>'
        ),
        // The pictures of the canvas (issue 170, D29): a disclosure of the four choices below.
        button(
            'Picture',
            'data-cv-pictures aria-expanded="false"',
            '<path d="M4 5h16v14H4zM4 15l5-5 4 4 2-2 5 5M15 9h.01"/>'
        )
    ]
    return `<div class="flex justify-end gap-1 border-t border-border px-3 py-1" id="cv-bar" data-cv-controls hidden>${buttons.join('')}</div>`
}

/**
 * The four choices of the pictures and the line that says what happened
 * (issue 170): the choices wait for their script (`export.ts`), which the
 * first press of the button loads, so no press of a choice is lost.
 */
function pictures(): string {
    const choices = ['Copy as PNG', 'Copy as SVG', 'Download PNG', 'Download SVG'].map(
        (name) =>
            `<button type="button" class="button-quiet" data-cv-export="${name.startsWith('Copy') ? 'copy' : 'download'} ${name.slice(-3).toLowerCase()}" disabled>${name}</button>`
    )
    return `<div class="flex flex-wrap justify-end gap-1 px-3 py-1" data-cv-menu hidden>${choices.join('')}</div><p class="px-3 text-sm text-muted" role="status" data-cv-status></p>`
}

/** The title of a node for the list and the edges. */
function titleOf(node: CanvasNode, shown: ReadonlyMap<string, ShownCard>): string {
    if (node.type === 'withheld') return NOT_PUBLISHED
    if (node.type === 'group') return node.label ?? ''
    if (isEmptyText(node)) return EMPTY_CARD
    return shown.get(node.id)?.title ?? ''
}

/** The nodes of the list, in the reading order: a group with no label and a text card with no text that no edge names are left out. */
function listedOf(canvas: Canvas, reading: readonly CanvasNode[]): CanvasNode[] {
    const named = new Set(canvas.edges.flatMap((edge) => [edge.fromNode, edge.toNode]))
    return reading.filter(
        (node) =>
            (!isEmptyText(node) || named.has(node.id)) &&
            !(node.type === 'group' && (node.label ?? '') === '')
    )
}

/**
 * The address of each card of the list that can have one (issue 177, point 14
 * of "The build" of the canonical form): `card-<id>`, the id of the node in
 * the canvas file, for a text, file or link card whose id is 1 to 64 letters
 * of `A-Z a-z 0-9 _ -` and is the id of no other node. It is the id of an
 * empty element at the start of its item of the list (the fragment of the
 * address leads there with no script; the search index does not read it) and
 * the mark of its card on the board (`data-cv-card`, which the module reads).
 * A group, a withheld card, a card that is not listed and a card whose id has
 * another form have none: no id of a withheld card reaches the page.
 */
function addressesOf(canvas: Canvas, listed: readonly CanvasNode[]): Map<string, string> {
    const count = new Map<string, number>()
    for (const node of canvas.nodes) count.set(node.id, (count.get(node.id) ?? 0) + 1)
    return new Map(
        listed
            .filter(
                (node) =>
                    (node.type === 'text' || node.type === 'file' || node.type === 'link') &&
                    /^[\w-]{1,64}$/u.test(node.id) &&
                    count.get(node.id) === 1
            )
            .map((node) => [node.id, `card-${node.id}`])
    )
}

/**
 * The id of the lines "Leads to" of each node of the list that leads to a
 * card (issue 176): a card on the board names them as its description
 * (`aria-describedby`), so a screen reader hears, with the focus on the card,
 * the names of the cards that it leads to, from the one function of those
 * names (`titleOf()`), also when the list is hidden.
 */
function leadsIdsOf(canvas: Canvas, reading: readonly CanvasNode[]): Map<CanvasNode, string> {
    const listed = listedOf(canvas, reading)
    const number = new Map(listed.map((node, index) => [node, index + 1]))
    const end = endOf(canvas)
    const ids = new Map<CanvasNode, string>()
    for (const edge of canvas.edges) {
        const from = end(edge.fromNode)
        const at = from === undefined ? undefined : number.get(from)
        const to = end(edge.toNode)
        if (from !== undefined && at !== undefined && to !== undefined && number.has(to)) {
            ids.set(from, `canvas-leads-${String(at)}`)
        }
    }
    return ids
}

/**
 * The node at an end of an edge, as the board draws it: the last node of the
 * file with that id. A canvas file can hold two nodes with one id; each item
 * of the list is numbered by its own place, never by the id, so every item
 * has an id of its own and a link "Leads to" reaches the node of the board.
 */
function endOf(canvas: Canvas): (id: string) => CanvasNode | undefined {
    const byId = new Map(canvas.nodes.map((node) => [node.id, node]))
    return (id) => byId.get(id)
}

/**
 * The list: the cards in the reading order, each with the cards that its
 * edges lead to (D11). It is the one part of the page that the full-text
 * index reads (issue 173, D18: the board is the same cards again): the text
 * of the cards and the labels, not the words of the page ("Not published",
 * "An empty card", "Leads to" and the name of the card that an edge leads
 * to, which the list holds already).
 */
function list(
    canvas: Canvas,
    reading: readonly CanvasNode[],
    shown: ReadonlyMap<string, ShownCard>
): string {
    const listed = listedOf(canvas, reading)
    const number = new Map(listed.map((node, index) => [node, index + 1]))
    const addresses = addressesOf(canvas, listed)
    const leads = leadsIdsOf(canvas, reading)
    const end = endOf(canvas)
    const leadsOf = (node: CanvasNode): string[] =>
        canvas.edges
            .filter((edge: CanvasEdge) => end(edge.fromNode) === node)
            .flatMap((edge) => {
                const to = end(edge.toNode)
                const at = to === undefined ? undefined : number.get(to)
                if (to === undefined || at === undefined) return []
                const label =
                    edge.label === undefined || edge.label === '' ? '' : ` (${escaped(edge.label)})`
                return [
                    `<p class="mt-1 text-xs text-muted"><span data-pagefind-ignore>Leads to <a href="#canvas-card-${String(at)}">${escaped(titleOf(to, shown))}</a></span>${label}</p>`
                ]
            })
    const items = listed.map((node) => {
        const id = `canvas-card-${String(number.get(node) ?? 0)}`
        let body: string
        if (node.type === 'group') {
            body = `<p class="font-semibold">${escaped(node.label ?? '')}</p>`
        } else if (node.type === 'withheld') {
            body = `<span class="chip" data-pagefind-ignore>${NOT_PUBLISHED}</span>`
        } else if (isEmptyText(node)) {
            body = `<p class="text-muted" data-pagefind-ignore>${EMPTY_CARD}</p>`
        } else {
            // The text of a card, as the text of a note: a link in it is a
            // link of the text for the mobile rules (`data-note-body`, R95).
            body = `<div class="note-text" data-note-body>${withoutIds(shown.get(node.id)?.html ?? '')}</div>`
        }
        const to = leads.get(node)
        const lines = leadsOf(node).join('')
        // The place of the address of the card (issue 177), outside the search index.
        const address = addresses.get(node.id)
        const place =
            address === undefined ? '' : `<span id="${address}" data-pagefind-ignore></span>`
        return `<li id="${id}" class="mt-4">${place}${body}${to === undefined ? lines : `<div id="${to}">${lines}</div>`}</li>`
    })
    return `<ol class="cv-list mt-6" data-cv-list data-pagefind-body>${items.join('')}</ol>`
}

/** The HTML of the board and the list of a canvas that the build shows. */
export function renderCanvas(canvas: Canvas, page: CanvasPage): string {
    const reading = readingOrder(canvas.nodes)
    const shown = new Map<string, ShownCard>()
    for (const node of reading) {
        if (node.type === 'text' || node.type === 'file' || node.type === 'link') {
            shown.set(
                node.id,
                isEmptyText(node) ? { title: EMPTY_CARD, html: '' } : page.cardOf(node)
            )
        }
    }
    // The list comes first: it is the form that every screen shows, so its
    // first image loads at once with a high priority (PERF-25), and the images
    // of the closed board stay lazy.
    const first = list(canvas, reading, shown).replace(/<img\b[^>]*>/u, (image) =>
        image.replace(/\sloading="lazy"/u, '').replace(/\s*\/?>$/u, ' fetchpriority="high">')
    )
    // The switch (D11): no button is chosen at first, so the width chooses.
    // The radio buttons come before both forms: CSS reads them with `~`.
    const choice = (id: string, label: string): string =>
        `<input type="radio" name="canvas-form" id="${id}" class="sr-only"><label for="${id}" class="chip">${label}</label>`
    return `<div class="cv-view mt-6">${choice('cv-board', 'Board')} ${choice('cv-list', 'List')}${first}${board(canvas, reading, shown, page)}</div>`
}
