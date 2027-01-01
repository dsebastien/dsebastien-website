import { childrenOf, endOf, startOf, stringOf, type Node, type Text } from './check-tree.ts'

// What one block of a note holds: its links, its embeds, its code and every
// other part that a translation keeps, each as the bytes of the note, and the
// text that a reader sees.

/** The sign that stands in a text for a part that is compared on its own (code, a link with no text). */
export const PART = '\uFFFC'

export interface Parts {
    /** The target of each link, with the title of a Markdown link. */
    readonly links: string[]
    /** The links that have a text of their own. */
    readonly labelled: string[]
    /** The embeds and the images, in their order, without the alternative text. */
    readonly embeds: string[]
    /** The alternative texts of the images, in their order. */
    readonly alternatives: string[]
    readonly code: string[]
    readonly math: string[]
    readonly comments: string[]
    readonly tags: string[]
    readonly footnotes: string[]
    /** The tags of raw HTML, in their order. */
    readonly html: string[]
    /** The number of each mark of the text. */
    readonly marks: { strong: number; emphasis: number; delete: number; highlight: number }
    /** The color signs of the highlights. */
    readonly signs: string[]
    inlineFootnotes: number
    /** The text that a reader sees, for the numbers. */
    text: string
    /** The targets that a reader sees because the link has no text. */
    targets: string
    /** The text outside links, for the language. */
    prose: string
    /** The text as the note writes it, where a sign of Markdown that was not read shows. */
    literal: string
}

/** The target of a wikilink as the note writes it: the text before the bar. */
function wikilinkTarget(slice: string): { target: string; label: string | undefined } {
    const inner = slice.replace(/^!?\[\[/u, '').replace(/\]\]$/u, '')
    const bar = inner.indexOf('|')
    if (bar === -1) return { target: inner, label: undefined }
    return { target: inner.slice(0, bar).replace(/\\$/u, ''), label: inner.slice(bar + 1) }
}

/** A part of an embed after a bar that is no text: a size, a place, an option of a view. */
const SETTING = /^\s*(?:\d+(?:x\d+)?|left|right|center|centre|inline|[\w-]+=.*)?\s*$/iu

/** The bytes of an embed without its alternative text, and that text. */
function embedOf(slice: string): { fixed: string; alternative: string } {
    const { target, label } = wikilinkTarget(slice)
    const parts = label?.split('|').map((part) => part.replace(/\\$/u, '')) ?? []
    return {
        fixed: `![[${[target, ...parts.map((part) => (SETTING.test(part) ? part : '…'))].join('|')}]]`,
        alternative: parts.filter((part) => !SETTING.test(part)).join(' ')
    }
}

/** The bytes of a Markdown link after its text: `](address "title")`. */
function afterText(node: Node, text: Text): string {
    const last = childrenOf(node).at(-1)
    return text.raw.slice(last === undefined ? startOf(node) + 1 : endOf(last), endOf(node))
}

/** The size at the end of the alternative text of an image: `alt|300`. */
const SIZE = /(?:^|\|)\s*\d+(?:x\d+)?\s*$/u

/** The sign at the start of a colored highlight. */
const COLOR_SIGN = /^\s*(\{[^}\s]*\}|\p{Extended_Pictographic}\uFE0F?)/u

/** The text of a node and its children, without the code. */
function plainText(node: Node): string {
    return node.type === 'text' ? (node.value ?? '') : childrenOf(node).map(plainText).join('')
}

function emptyParts(): Parts {
    return {
        links: [],
        labelled: [],
        embeds: [],
        alternatives: [],
        code: [],
        math: [],
        comments: [],
        tags: [],
        footnotes: [],
        html: [],
        marks: { strong: 0, emphasis: 0, delete: 0, highlight: 0 },
        signs: [],
        inlineFootnotes: 0,
        text: '',
        targets: '',
        prose: '',
        literal: ''
    }
}

/** Reads one node into the parts. `inLink`: inside the text of a link. */
function read(node: Node, text: Text, parts: Parts, inLink: boolean): void {
    const into = (): void => {
        for (const child of childrenOf(node)) read(child, text, parts, inLink)
    }
    const part = (): void => {
        parts.text += PART
        parts.prose += PART
    }
    switch (node.type) {
        case 'text':
            parts.text += node.value ?? ''
            parts.prose += inLink ? '' : (node.value ?? '')
            parts.literal += text.slice(node)
            return
        case 'break':
            parts.text += '\n'
            parts.prose += '\n'
            parts.literal += '\n'
            return
        case 'wikilink': {
            const slice = text.slice(node)
            if (node['embedded'] === true) {
                const { fixed, alternative } = embedOf(slice)
                parts.embeds.push(fixed)
                parts.alternatives.push(alternative)
                part()
                return
            }
            const { target, label } = wikilinkTarget(slice)
            parts.links.push(`[[${target}]]`)
            parts.prose += PART
            if (label === undefined) {
                parts.targets += ` ${target}`
                parts.text += PART
            } else {
                parts.labelled.push(`[[${target}]]`)
                parts.text += label
            }
            return
        }
        case 'link': {
            const slice = text.slice(node)
            // An address alone is its own text.
            if (!slice.startsWith('[')) {
                parts.links.push(slice)
                part()
                return
            }
            const key = afterText(node, text)
            parts.links.push(key)
            if (plainText(node).trim() !== '') parts.labelled.push(key)
            parts.prose += PART
            for (const child of childrenOf(node)) read(child, text, parts, true)
            return
        }
        case 'linkReference':
            parts.links.push(`[${stringOf(node, 'identifier')}]`)
            parts.prose += PART
            for (const child of childrenOf(node)) read(child, text, parts, true)
            return
        case 'image':
        case 'imageReference': {
            const slice = text.slice(node)
            const close = node.type === 'image' ? slice.lastIndexOf('](') : slice.indexOf(']')
            const alternative = close === -1 ? '' : slice.slice(2, close)
            const size = SIZE.exec(alternative)?.[0] ?? ''
            parts.embeds.push(`![${size}${close === -1 ? slice : slice.slice(close)}`)
            parts.alternatives.push(alternative.slice(0, alternative.length - size.length))
            part()
            return
        }
        case 'inlineCode':
            parts.code.push(text.slice(node))
            part()
            return
        case 'inlineMath':
        case 'math':
            parts.math.push(text.slice(node))
            part()
            return
        case 'comment':
            parts.comments.push(text.slice(node))
            return
        case 'html': {
            const slice = text.slice(node)
            if (slice.startsWith('<!--')) {
                parts.comments.push(slice)
                return
            }
            parts.html.push(slice)
            part()
            return
        }
        case 'tag':
            parts.tags.push(text.slice(node))
            part()
            return
        case 'footnoteReference':
            parts.footnotes.push(text.slice(node))
            part()
            return
        case 'footnote':
            parts.inlineFootnotes += 1
            parts.text += ' ('
            parts.prose += ' ('
            into()
            parts.text += ')'
            parts.prose += ')'
            return
        case 'strong':
        case 'emphasis':
        case 'delete':
            parts.marks[node.type] += 1
            into()
            return
        case 'highlight': {
            parts.marks.highlight += 1
            const sign = COLOR_SIGN.exec(plainText(node))?.[1]
            if (sign !== undefined) parts.signs.push(sign)
            into()
            return
        }
        default:
            if (node.children === undefined) {
                parts.literal += text.slice(node)
                return
            }
            into()
            if (['paragraph', 'heading', 'listItem', 'tableCell'].includes(node.type)) {
                parts.text += '\n'
                parts.prose += '\n'
                parts.literal += '\n'
            }
    }
}

/** The parts of a block. */
export function partsOf(node: Node, text: Text): Parts {
    const parts = emptyParts()
    for (const child of childrenOf(node)) read(child, text, parts, false)
    return parts
}

/** The text of a block outside its links and its code. */
export function proseOf(node: Node, text: Text): string {
    return partsOf(node, text).prose
}

/**
 * The elements of some tags of raw HTML: each pair of tags as one value, and
 * each tag with no partner. The order of two elements can change with the
 * order of the words, a pair that opens and closes cannot.
 */
export function elementsOf(tags: readonly string[]): string[] {
    const open: { name: string; tag: string }[] = []
    const found: string[] = []
    for (const tag of tags) {
        const name = /^<\/?([^\s/>]+)/u.exec(tag)?.[1]?.toLowerCase() ?? tag
        if (!tag.startsWith('</')) {
            open.push({ name, tag })
            continue
        }
        const at = open.findLastIndex((one) => one.name === name)
        const start = open[at]
        if (start === undefined) {
            found.push(tag)
            continue
        }
        open.splice(at, 1)
        found.push(`${start.tag}…${tag}`)
    }
    return [...found, ...open.map(({ tag }) => tag)]
}
