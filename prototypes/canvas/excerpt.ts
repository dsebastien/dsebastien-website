// The start of a note for a file card of a canvas (prototype of issue 82,
// decision D7 of the design note): a card shows the start of its note, never
// the whole of a long one. The cut is made on the Markdown, between two
// blocks, so the conversion of the site reads a text that is whole.

/** How many characters of a note a card takes at least, before it stops at the end of a block. */
export const CARD_TEXT_LIMIT = 500

/** The area of a card that one character of its text takes, in square pixels of the canvas. */
const CHARACTER_AREA = 250

/**
 * How many characters of its note a card of this size takes: what its box
 * can show, and never less than the limit of a small card. A tall card of a
 * long note is then full, and a small card stays short.
 */
export function cardTextLimit(card: { width: number; height: number }): number {
    return Math.max(CARD_TEXT_LIMIT, Math.round((card.width * card.height) / CHARACTER_AREA))
}

export interface NoteStart {
    readonly text: string
    /** True when the note has more text than the card shows. */
    readonly cut: boolean
}

const FENCE = /^\s*(```|~~~)/u

/** The blocks of a text: what empty lines separate, a block of code as one block. */
function blocksOf(text: string): string[] {
    const blocks: string[] = []
    let current: string[] = []
    let fence: string | undefined
    for (const line of text.split('\n')) {
        const mark = FENCE.exec(line)?.[1]
        if (mark !== undefined) {
            if (fence === undefined) fence = mark
            else if (fence === mark) fence = undefined
        }
        if (line.trim() === '' && fence === undefined) {
            if (current.length > 0) blocks.push(current.join('\n'))
            current = []
        } else if (line.trim() !== '' || current.length > 0) {
            current.push(line)
        }
    }
    if (current.length > 0) blocks.push(current.join('\n'))
    return blocks
}

/**
 * The start of the text of a note: without its properties and without a
 * first heading that repeats its title, up to the end of the block that
 * reaches the limit.
 */
export function startOf(note: string, title: string, limit = CARD_TEXT_LIMIT): NoteStart {
    let text = note.replace(/^\uFEFF+/u, '').replaceAll('\r\n', '\n')
    const properties = /^---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n|$)/u.exec(text)
    if (properties !== null) text = text.slice(properties[0].length)
    const blocks = blocksOf(text)
    // The first line, also when the text of the note follows it with no empty line.
    const [first = ''] = blocks
    const [heading = '', ...rest] = first.split('\n')
    if (/^#\s/u.test(heading) && heading.slice(1).trim() === title.trim()) {
        blocks.shift()
        if (rest.length > 0) blocks.unshift(rest.join('\n'))
    }
    const taken: string[] = []
    let length = 0
    for (const block of blocks) {
        if (length >= limit) break
        taken.push(block)
        length += block.length
    }
    return { text: taken.join('\n\n'), cut: taken.length < blocks.length }
}
