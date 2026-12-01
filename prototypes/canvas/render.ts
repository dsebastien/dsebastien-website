import type { Canvas, CanvasEdge, CanvasNode, FileNode, TextNode } from './canvas.ts'
import { arrowHead, edgeGeometry } from './edges.ts'
import { frameOf, readingOrder, type Placed } from './layout.ts'

// The fragment of a page that the build makes of a canvas (prototype of
// issue 82). It works with no script and holds no `style` attribute, which
// the Content Security Policy of the site refuses (`page-policy.ts`): every
// place and every size is an attribute of SVG.
//
// A fragment has two forms of the same cards, and CSS shows one of them:
//
// - The board: one SVG with the frame of the canvas as its `viewBox`. A group
//   is a rectangle, an edge is a path, and a card is HTML in a
//   `foreignObject` at the place of its node. The cards come in the reading
//   order, so the keyboard and a screen reader go through them in that order.
// - The list: the same cards in the reading order, each with the cards that
//   its edges lead to. It is the form of a small screen, and the form that a
//   reader can choose on a wide one.
//
// An embed in a note has the board only, with a link to the page.

/** What a file card shows of its file. */
export interface ShownFile {
    readonly kind: 'note' | 'image' | 'file'
    /** The name that the card shows: the title of a note, or the name of a file. */
    readonly title: string
    /** The page of the note or the address of the file. */
    readonly href?: string
    /** The HTML of the content: the text of the note, the image. Empty for a file with no view. */
    readonly html: string
}

/** What the build gives the renderer of a canvas. */
export interface CanvasContext {
    /** A prefix for the ids and the names of this fragment: one per canvas on a page. */
    readonly prefix: string
    /** The title of the canvas. */
    readonly title: string
    readonly form: 'page' | 'embed'
    /** The address of the page of the canvas, for an embed. */
    readonly href?: string
    /** The HTML of a text card: its Markdown, converted as the text of a note. */
    textOf(node: TextNode): string
    /** What a file card shows, or `undefined` when its file must not show (business rule 5). */
    fileOf(node: FileNode): ShownFile | undefined
}

/** The text of a card whose note is not published. It names nothing. */
export const NOT_PUBLISHED = 'A note that is not published'

/**
 * The widest canvas whose board is as wide as its box: a wider one would be
 * too small to read there (less than 60 percent of its size in a box of
 * 1,200 px), so it keeps 60 percent of its size and its box scrolls.
 */
export const FIT_LIMIT = 2000
const SCROLL_SCALE = 0.6

const CORNER = 12

function escaped(text: string): string {
    return text
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
}

type Attributes = Readonly<Record<string, string | number | boolean | undefined>>

function tag(name: string, attributes: Attributes, inner?: string): string {
    const written = Object.entries(attributes)
        .filter(([, value]) => value !== undefined && value !== false)
        .map(([key, value]) => (value === true ? ` ${key}` : ` ${key}="${escaped(String(value))}"`))
        .join('')
    return inner === undefined ? `<${name}${written}/>` : `<${name}${written}>${inner}</${name}>`
}

/** The class of a preset color, or the attributes of a color of the author. */
function colorOf(
    color: string | undefined,
    attribute: 'stroke' | 'fill' | 'both'
): { className: string; attributes: Attributes } {
    if (color === undefined) return { className: '', attributes: {} }
    if (!color.startsWith('#')) return { className: ` canvas-color-${color}`, attributes: {} }
    return {
        className: ' canvas-custom',
        attributes: {
            ...(attribute === 'fill' ? {} : { stroke: color }),
            ...(attribute === 'stroke' ? {} : { fill: color })
        }
    }
}

/** The HTML of a card without the ids of its content: the ids of a page are in the list form only. */
function withoutIds(html: string): string {
    return html.replace(/<[a-z][^>]*>/giu, (element) => element.replace(/\sid="[^"]*"/u, ''))
}

/** True for an address that a link card may lead to. */
function isWebAddress(url: string): boolean {
    try {
        return ['http:', 'https:'].includes(new URL(url).protocol)
    } catch {
        return false
    }
}

function hostOf(url: string): string {
    try {
        return new URL(url).hostname.replace(/^www\./u, '')
    } catch {
        return url
    }
}

/** The first line of a text card, as plain words: the name of the card for an edge. */
function firstLine(text: string): string {
    const line =
        text
            .split('\n')
            .map((each) =>
                each
                    .replace(/^[\s>#*+-]+/u, '')
                    .replace(/^\[![a-z]+\][+-]?\s*/iu, '')
                    .replace(/!?\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/gu, '$1')
                    .replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
                    .replace(/[*_=~`]/gu, '')
                    .trim()
            )
            .find((each) => each !== '') ?? 'Text'
    return line.length > 48 ? `${line.slice(0, 47).trimEnd()}…` : line
}

/** A node as the renderer shows it: its card, and its name for the edges. */
interface Shown {
    readonly node: CanvasNode
    readonly id: string
    readonly name: string
    readonly kind: 'text' | 'note' | 'image' | 'file' | 'link' | 'group' | 'withheld'
    /** The HTML inside the card. */
    readonly inner: string
}

function shownNode(node: CanvasNode, id: string, context: CanvasContext): Shown {
    const withheld: Shown = {
        node,
        id,
        name: NOT_PUBLISHED,
        kind: 'withheld',
        inner: tag('p', { class: 'canvas-withheld-text' }, escaped(NOT_PUBLISHED))
    }
    switch (node.type) {
        case 'text':
            return {
                node,
                id,
                name: firstLine(node.text),
                kind: 'text',
                inner: tag('div', { class: 'canvas-card-body note-text' }, context.textOf(node))
            }
        case 'file': {
            const file = context.fileOf(node)
            if (file === undefined) return withheld
            const title = tag(
                'p',
                { class: 'canvas-card-title' },
                file.href === undefined
                    ? escaped(file.title)
                    : tag('a', { href: file.href }, escaped(file.title))
            )
            if (file.kind === 'image') {
                return {
                    node,
                    id,
                    name: file.title,
                    kind: 'image',
                    inner: tag('div', { class: 'canvas-card-media' }, file.html)
                }
            }
            // A file with no view names its kind: the end of its name.
            const dot = file.title.lastIndexOf('.')
            const ending = file.kind === 'file' && dot !== -1 ? file.title.slice(dot + 1) : ''
            return {
                node,
                id,
                name: file.title,
                kind: file.kind,
                inner:
                    title +
                    (ending === ''
                        ? ''
                        : tag(
                              'p',
                              { class: 'canvas-card-source' },
                              `${escaped(ending.toUpperCase())} file`
                          )) +
                    (file.html === ''
                        ? ''
                        : tag('div', { class: 'canvas-card-body note-text' }, file.html))
            }
        }
        case 'link': {
            const host = hostOf(node.url)
            return {
                node,
                id,
                name: host,
                kind: 'link',
                inner: isWebAddress(node.url)
                    ? tag(
                          'p',
                          { class: 'canvas-card-title' },
                          tag('a', { href: node.url, rel: 'noopener noreferrer' }, escaped(host))
                      ) + tag('p', { class: 'canvas-card-source' }, escaped(node.url))
                    : tag('p', { class: 'canvas-card-source' }, escaped(node.url))
            }
        }
        case 'group':
            return { node, id, name: node.label ?? 'Group', kind: 'group', inner: '' }
        case 'withheld':
            return withheld
    }
}

/** Where the edges of a node lead to, as a sentence with links into the list. */
function leadsOf(
    shown: Shown,
    edges: readonly CanvasEdge[],
    byId: ReadonlyMap<string, Shown>,
    linked: boolean
): string {
    const parts: string[] = []
    const name = (other: Shown, label: string | undefined): string =>
        (linked ? tag('a', { href: `#${other.id}` }, escaped(other.name)) : escaped(other.name)) +
        (label === undefined ? '' : ` (${escaped(label)})`)
    for (const edge of edges) {
        const from = byId.get(edge.fromNode)
        const to = byId.get(edge.toNode)
        if (from === undefined || to === undefined) continue
        const toArrow = (edge.toEnd ?? 'arrow') === 'arrow'
        const fromArrow = edge.fromEnd === 'arrow'
        if (from === shown) {
            parts.push(`${toArrow ? 'Leads to' : 'Linked with'} ${name(to, edge.label)}`)
        } else if (to === shown && (fromArrow || !toArrow)) {
            parts.push(`${fromArrow ? 'Leads to' : 'Linked with'} ${name(from, edge.label)}`)
        }
    }
    return parts.length === 0 ? '' : `${parts.join('. ')}.`
}

/** Every node of an order, the nodes of a group after it. */
function flat(placed: readonly Placed[]): CanvasNode[] {
    return placed.flatMap(({ node, inside }) => [node, ...flat(inside)])
}

function cardClass(shown: Shown): string {
    return `canvas-card canvas-card-${shown.kind}`
}

/** The switch between the board and the list: radio buttons, so it needs no script. */
function switchOf(prefix: string): string {
    const name = `${prefix}-view`
    const choice = (value: string, label: string): string =>
        tag('input', {
            type: 'radio',
            name,
            id: `${prefix}-${value}`,
            class: `canvas-choice canvas-as-${value}`
        }) +
        tag(
            'label',
            { for: `${prefix}-${value}`, class: `canvas-choice-label canvas-label-${value}` },
            label
        )
    return tag(
        'fieldset',
        { class: 'canvas-switch' },
        tag('legend', { class: 'sr-only' }, 'The form of the canvas') +
            // The choice of the screen: a wide one shows the board, a small one the list.
            tag('input', {
                type: 'radio',
                name,
                class: 'canvas-auto',
                checked: true,
                hidden: true
            }) +
            choice('board', 'Board') +
            choice('list', 'List')
    )
}

function icon(path: string): string {
    return tag(
        'svg',
        {
            'viewBox': '0 0 24 24',
            'width': 20,
            'height': 20,
            'fill': 'none',
            'stroke': 'currentColor',
            'stroke-width': 2,
            'stroke-linecap': 'round',
            'aria-hidden': 'true'
        },
        tag('path', { d: path })
    )
}

/** The buttons of the board, beside the switch. They are hidden until the script of the page shows them. */
function controls(): string {
    const button = (action: string, label: string, path: string): string =>
        tag(
            'button',
            {
                'type': 'button',
                'class': 'canvas-control',
                'data-canvas-action': action,
                'aria-label': label,
                'title': label
            },
            icon(path)
        )
    return tag(
        'div',
        { 'class': 'canvas-controls', 'data-canvas-controls': true, 'hidden': true },
        button('in', 'Zoom in', 'M12 5v14M5 12h14') +
            button('out', 'Zoom out', 'M5 12h14') +
            button('fit', 'Show the whole canvas', 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5') +
            button('full', 'Full screen', 'M4 4h16v16H4z')
    )
}

function board(
    canvas: Canvas,
    order: readonly Placed[],
    byId: ReadonlyMap<string, Shown>,
    context: CanvasContext
): string {
    const frame = frameOf(canvas.nodes)
    const groups: string[] = []
    for (const node of flat(order)) {
        if (node.type !== 'group') continue
        const color = colorOf(node.color, 'both')
        groups.push(
            tag(
                'g',
                { class: `canvas-group${color.className}` },
                tag('rect', {
                    class: 'canvas-group-frame',
                    x: node.x,
                    y: node.y,
                    width: node.width,
                    height: node.height,
                    rx: CORNER,
                    ...color.attributes
                }) +
                    (node.label === undefined
                        ? ''
                        : tag(
                              'text',
                              { class: 'canvas-group-label', x: node.x + 4, y: node.y - 12 },
                              escaped(node.label)
                          ))
            )
        )
    }
    const lines: string[] = []
    const labels: string[] = []
    for (const edge of canvas.edges) {
        const from = byId.get(edge.fromNode)?.node
        const to = byId.get(edge.toNode)?.node
        if (from === undefined || to === undefined) continue
        const geometry = edgeGeometry(from, to, edge.fromSide, edge.toSide)
        const stroke = colorOf(edge.color, 'stroke')
        const fill = colorOf(edge.color, 'fill')
        const heads =
            ((edge.toEnd ?? 'arrow') === 'arrow'
                ? tag('path', {
                      class: 'canvas-edge-head',
                      d: arrowHead(geometry.end, geometry.toSide),
                      ...fill.attributes
                  })
                : '') +
            (edge.fromEnd === 'arrow'
                ? tag('path', {
                      class: 'canvas-edge-head',
                      d: arrowHead(geometry.start, geometry.fromSide),
                      ...fill.attributes
                  })
                : '')
        lines.push(
            tag(
                'g',
                { class: `canvas-edge${stroke.className}` },
                tag('path', { class: 'canvas-edge-line', d: geometry.path, ...stroke.attributes }) +
                    heads
            )
        )
        if (edge.label !== undefined) {
            labels.push(
                tag(
                    'text',
                    {
                        'class': 'canvas-edge-label',
                        'x': geometry.middle.x,
                        'y': geometry.middle.y,
                        'text-anchor': 'middle',
                        'dominant-baseline': 'middle'
                    },
                    escaped(edge.label)
                )
            )
        }
    }
    const cards = (placed: readonly Placed[]): string =>
        placed
            .map(({ node, inside }) => {
                const shown = byId.get(node.id)
                if (shown === undefined) return ''
                if (node.type === 'group') {
                    return tag('g', { 'role': 'group', 'aria-label': shown.name }, cards(inside))
                }
                const color = colorOf(node.color, 'both')
                const place = { x: node.x, y: node.y, width: node.width, height: node.height }
                const leads = leadsOf(shown, canvas.edges, byId, false)
                return tag(
                    'g',
                    { class: `canvas-node canvas-node-${shown.kind}${color.className}` },
                    tag('rect', { class: 'canvas-node-base', ...place, rx: CORNER }) +
                        tag('rect', {
                            class: 'canvas-node-frame',
                            ...place,
                            rx: CORNER,
                            ...color.attributes
                        }) +
                        tag(
                            'foreignObject',
                            place,
                            tag(
                                'div',
                                { class: cardClass(shown) },
                                withoutIds(shown.inner) +
                                    (leads === '' ? '' : tag('p', { class: 'sr-only' }, leads))
                            )
                        )
                )
            })
            .join('')
    // A canvas that is wider than the limit keeps a part of its size, and its box scrolls.
    const fits = context.form === 'embed' || frame.width <= FIT_LIMIT
    const scale = fits ? 1 : SCROLL_SCALE
    return tag(
        'div',
        {
            'class': `canvas-board ${fits ? 'canvas-board-fit' : 'canvas-board-scroll'}`,
            'data-canvas-board': true,
            'data-pagefind-ignore': context.form === 'page'
        },
        // The box of the picture can scroll, so the keyboard must reach it.
        tag(
            'div',
            {
                'class': 'canvas-view',
                'role': 'region',
                'aria-label': `Board of the canvas ${context.title}`,
                'tabindex': 0,
                'data-canvas-view': true
            },
            tag(
                'svg',
                {
                    'class': 'canvas-picture',
                    'viewBox': `${String(frame.x)} ${String(frame.y)} ${String(frame.width)} ${String(frame.height)}`,
                    'width': Math.round(frame.width * scale),
                    'height': Math.round(frame.height * scale),
                    'data-canvas-picture': true
                },
                tag('g', { 'class': 'canvas-groups', 'aria-hidden': 'true' }, groups.join('')) +
                    tag('g', { 'class': 'canvas-edges', 'aria-hidden': 'true' }, lines.join('')) +
                    tag('g', { class: 'canvas-nodes' }, cards(order)) +
                    tag(
                        'g',
                        { 'class': 'canvas-edge-labels', 'aria-hidden': 'true' },
                        labels.join('')
                    )
            )
        )
    )
}

function list(canvas: Canvas, order: readonly Placed[], byId: ReadonlyMap<string, Shown>): string {
    const items = (placed: readonly Placed[]): string =>
        tag(
            'ol',
            { class: 'canvas-list' },
            placed
                .map(({ node, inside }) => {
                    const shown = byId.get(node.id)
                    if (shown === undefined) return ''
                    const color = node.color?.startsWith('#') === false ? node.color : undefined
                    const colorClass = color === undefined ? '' : ` canvas-color-${color}`
                    const leads = leadsOf(shown, canvas.edges, byId, true)
                    const leadsLine = leads === '' ? '' : tag('p', { class: 'canvas-leads' }, leads)
                    if (node.type === 'group') {
                        return tag(
                            'li',
                            { class: `canvas-list-group${colorClass}`, id: shown.id },
                            tag('h2', { class: 'canvas-list-group-title' }, escaped(shown.name)) +
                                leadsLine +
                                items(inside)
                        )
                    }
                    return tag(
                        'li',
                        { class: `canvas-list-item${colorClass}`, id: shown.id },
                        tag('div', { class: cardClass(shown) }, shown.inner) + leadsLine
                    )
                })
                .join('')
        )
    return tag('div', { class: 'canvas-reading' }, items(order))
}

/**
 * The fragment of a page for a canvas. Give it the canvas after the filter
 * (`shownCanvas`); a file card that `fileOf` refuses shows as a note that is
 * not published all the same.
 */
export function renderCanvas(canvas: Canvas, context: CanvasContext): string {
    const order = readingOrder(canvas.nodes)
    const byId = new Map<string, Shown>()
    flat(order).forEach((node, index) => {
        byId.set(node.id, shownNode(node, `${context.prefix}-${String(index + 1)}`, context))
    })
    const page = context.form === 'page'
    return tag(
        'figure',
        { 'class': `canvas canvas-${context.form}`, 'data-canvas': true },
        (page ? tag('div', { class: 'canvas-bar' }, switchOf(context.prefix) + controls()) : '') +
            board(canvas, order, byId, context) +
            (page ? list(canvas, order, byId) : '') +
            (page || context.href === undefined
                ? ''
                : tag(
                      'figcaption',
                      { class: 'canvas-caption' },
                      tag(
                          'a',
                          { href: context.href },
                          `Open the canvas “${escaped(context.title)}”`
                      )
                  ))
    )
}
