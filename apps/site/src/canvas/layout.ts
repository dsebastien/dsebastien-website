import type { Box, CanvasNode, Side } from './cleaned.ts'

// The places of a board (issue 165): its frame, the reading order of its
// cards (D12), the order in which it draws them (D26), the chip of a
// withheld card (D6) and the curve of an edge. Plain numbers: the board is
// an SVG whose every place is an attribute.

/** The ground around the nodes of a board, in the units of the canvas. */
export const FRAME_MARGIN = 48

/** The box of the chip of a withheld card, in the units of the canvas (D6). */
export const CHIP = { width: 140, height: 36 } as const

/** The box that holds every node, with a margin. */
export function frameOf(nodes: readonly Box[], margin = FRAME_MARGIN): Box {
    if (nodes.length === 0) {
        return { x: 0, y: 0, width: 2 * margin, height: 2 * margin }
    }
    const left = Math.min(...nodes.map((node) => node.x))
    const top = Math.min(...nodes.map((node) => node.y))
    const right = Math.max(...nodes.map((node) => node.x + node.width))
    const bottom = Math.max(...nodes.map((node) => node.y + node.height))
    return {
        x: left - margin,
        y: top - margin,
        width: right - left + 2 * margin,
        height: bottom - top + 2 * margin
    }
}

function area(box: Box): number {
    return box.width * box.height
}

/** True when the group holds the middle of the box (JSON Canvas does not say which nodes a group holds). */
function holdsMiddle(group: Box, box: Box): boolean {
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    return x >= group.x && x <= group.x + group.width && y >= group.y && y <= group.y + group.height
}

/** True when a larger group holds the middle of the node: the groups that a node is in. */
export function holds(group: Box, node: Box): boolean {
    return group !== node && area(group) > area(node) && holdsMiddle(group, node)
}

/** The groups in the order in which the board draws them: a group comes over the larger ones (issue 306). */
export function largestFirst<T extends Box>(groups: readonly T[]): T[] {
    return groups.toSorted((one, two) => area(two) - area(one))
}

/**
 * The nodes in the reading order (D12): from the top to the bottom, and in
 * a row from the left to the right; a group comes with the nodes inside it,
 * and a node is in the smallest group that holds its middle.
 */
export function readingOrder<T extends CanvasNode>(nodes: readonly T[]): T[] {
    const groups = nodes.filter((node) => node.type === 'group')
    const parentOf = new Map<T, T | undefined>()
    for (const node of nodes) {
        const holders = groups.filter((group) => holds(group, node))
        holders.sort((one, two) => area(one) - area(two))
        parentOf.set(node, holders[0])
    }
    const byPlace = (one: T, two: T): number => one.y - two.y || one.x - two.x
    const childrenOf = (parent: T | undefined): T[] =>
        nodes.filter((node) => parentOf.get(node) === parent).sort(byPlace)
    const ordered: T[] = []
    const walk = (parent: T | undefined): void => {
        for (const node of childrenOf(parent)) {
            ordered.push(node)
            if (node.type === 'group') walk(node)
        }
    }
    walk(undefined)
    return ordered
}

function overlap(one: Box, two: Box): boolean {
    return (
        one.x < two.x + two.width &&
        two.x < one.x + one.width &&
        one.y < two.y + two.height &&
        two.y < one.y + one.height
    )
}

/**
 * The order in which the board draws its cards (D26): the reading order,
 * but where two cards overlap, the lower one of the file (`layers`, the
 * order of the file) comes first, so a small card on a picture stays on it.
 */
export function drawingOrder<T extends Box>(reading: readonly T[], layers: readonly T[]): T[] {
    const layer = new Map(layers.map((node, index) => [node, index]))
    const left = [...reading]
    const drawn: T[] = []
    while (left.length > 0) {
        // The first card of the reading order that no card left below it covers.
        const index = left.findIndex(
            (node) =>
                !left.some(
                    (other) =>
                        other !== node &&
                        (layer.get(other) ?? 0) < (layer.get(node) ?? 0) &&
                        overlap(other, node)
                )
        )
        const [next] = left.splice(Math.max(index, 0), 1)
        if (next !== undefined) drawn.push(next)
    }
    return drawn
}

/** The box of the chip of a withheld card: in the middle of its box, never larger than it. */
export function chipBox(box: Box): Box {
    const width = Math.min(CHIP.width, box.width)
    const height = Math.min(CHIP.height, box.height)
    return {
        x: box.x + Math.round((box.width - width) / 2),
        y: box.y + Math.round((box.height - height) / 2),
        width,
        height
    }
}

export interface Point {
    readonly x: number
    readonly y: number
}

const NORMAL: Readonly<Record<Side, Point>> = {
    top: { x: 0, y: -1 },
    right: { x: 1, y: 0 },
    bottom: { x: 0, y: 1 },
    left: { x: -1, y: 0 }
}

function middleOf(box: Box): Point {
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/** The side of a box that faces another box, when the edge names none. */
export function facingSide(box: Box, other: Box): Side {
    const from = middleOf(box)
    const to = middleOf(other)
    const dx = to.x - from.x
    const dy = to.y - from.y
    if (Math.abs(dx) * box.height >= Math.abs(dy) * box.width) {
        return dx >= 0 ? 'right' : 'left'
    }
    return dy >= 0 ? 'bottom' : 'top'
}

function pointOn(box: Box, side: Side): Point {
    const middle = middleOf(box)
    const normal = NORMAL[side]
    return {
        x: middle.x + (normal.x * box.width) / 2,
        y: middle.y + (normal.y * box.height) / 2
    }
}

/** A number of a path: at most two decimals. */
function written(value: number): string {
    return String(Math.round(value * 100) / 100)
}

function moved(point: Point, side: Side, distance: number): Point {
    return { x: point.x + NORMAL[side].x * distance, y: point.y + NORMAL[side].y * distance }
}

export interface EdgePath {
    /** The `d` attribute of the path. */
    readonly d: string
    readonly from: Point
    readonly to: Point
    readonly fromSide: Side
    readonly toSide: Side
    /** The middle of the curve: the place of its label. */
    readonly middle: Point
}

/**
 * The path of an edge between two boxes: from the middle of a side to the
 * middle of a side, a cubic curve whose handles leave each side straight
 * out, as Obsidian draws it.
 */
export function edgePath(from: Box, to: Box, fromSide?: Side, toSide?: Side): EdgePath {
    const start = fromSide ?? facingSide(from, to)
    const end = toSide ?? facingSide(to, from)
    const a = pointOn(from, start)
    const b = pointOn(to, end)
    const distance = Math.hypot(b.x - a.x, b.y - a.y)
    const handle = Math.max(40, Math.min(150, distance * 0.75))
    const c1 = moved(a, start, handle)
    const c2 = moved(b, end, handle)
    const at = (t: number, p0: number, p1: number, p2: number, p3: number): number =>
        (1 - t) ** 3 * p0 + 3 * (1 - t) ** 2 * t * p1 + 3 * (1 - t) * t ** 2 * p2 + t ** 3 * p3
    const point = (p: Point): string => `${written(p.x)},${written(p.y)}`
    return {
        d: `M${point(a)} C${point(c1)} ${point(c2)} ${point(b)}`,
        from: a,
        to: b,
        fromSide: start,
        toSide: end,
        middle: {
            x: Math.round(at(0.5, a.x, c1.x, c2.x, b.x) * 100) / 100,
            y: Math.round(at(0.5, a.y, c1.y, c2.y, b.y) * 100) / 100
        }
    }
}

/** The triangle of an arrow whose tip is at a point of a side, pointing into the box. */
export function arrowHead(tip: Point, side: Side, size = 12): string {
    const back = moved(tip, side, size)
    const across = { x: -NORMAL[side].y, y: NORMAL[side].x }
    const half = size / 2
    const one = { x: back.x + across.x * half, y: back.y + across.y * half }
    const two = { x: back.x - across.x * half, y: back.y - across.y * half }
    const point = (p: Point): string => `${written(p.x)},${written(p.y)}`
    return `M${point(tip)} L${point(one)} L${point(two)} Z`
}

/** The far view of a title (issue 168, D22): its lines and the size of its type, in the units of the canvas. */
export interface TitleLines {
    readonly size: number
    readonly lines: readonly string[]
}

/** The most lines of a title in the far view. */
export const TITLE_LINES = 3

/** The widest title in the far view, in sizes of its type: sixty narrow characters. A longer title ends with an ellipsis. */
export const TITLE_WIDTH = 36

/** The share of the shorter side of a box that its margin takes, on each side. */
const TITLE_MARGIN = 0.08

/**
 * The width of each class of characters, in sizes of the type: a safe guess,
 * wider than the letters of the site at weight 600 (Noto Sans and the fonts
 * of the systems after it), so a title stays in its card. The first class
 * that holds a character gives its width; any other character is 0.65. Only
 * the build reads it: the module of the board does not import this file.
 */
const WIDTHS: readonly (readonly [RegExp, number])[] = [
    // A mark that joins the character before it: a combining mark, a variation selector, the joiner.
    [/[\p{M}‍]/u, 0],
    [/[\p{Ideographic}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u, 1],
    [/\p{Extended_Pictographic}/u, 1.4],
    [/\s/u, 0.3],
    [/[fijlrtI.,:;'"!|()[\]{}-]/u, 0.45],
    [/[mwMW@%…]/u, 1],
    [/\p{Lu}/u, 0.8]
]

/** The width of a text in its type, in sizes of the type (`WIDTHS`). */
function widthOf(text: string): number {
    let width = 0
    for (const character of text) {
        width += WIDTHS.find(([kind]) => kind.test(character))?.[1] ?? 0.65
    }
    return width
}

/** The width of the lines of a title: a line before another one ends with the space between them. */
function linesWidth(lines: readonly string[]): number {
    return Math.max(
        ...lines.map((line, index) => widthOf(index < lines.length - 1 ? `${line} ` : line))
    )
}

/** The words of a title on lines of at most `room` sizes of the type (a longer word is a line of its own). */
function wrapped(words: readonly string[], room: number): string[] {
    const lines: string[] = []
    for (const word of words) {
        const last = lines.at(-1)
        if (last !== undefined && widthOf(`${last} ${word}`) <= room) {
            lines[lines.length - 1] = `${last} ${word}`
        } else {
            lines.push(word)
        }
    }
    return lines
}

const GRAPHEMES = new Intl.Segmenter('en', { granularity: 'grapheme' })

/**
 * The first characters of a word that fit in `TITLE_WIDTH` with an ellipsis,
 * cut between two characters as a reader sees them (never inside a pair of
 * surrogates, a joined emoji or a letter with its marks).
 */
function cutWord(word: string): string {
    let kept = ''
    for (const { segment } of GRAPHEMES.segment(word)) {
        if (widthOf(`${kept}${segment}…`) > TITLE_WIDTH) break
        kept += segment
    }
    return `${kept}…`
}

/**
 * The title of a card in the far view (D22): the largest type with which its
 * words fill the box with a margin, on one to `TITLE_LINES` lines, 1.2 sizes
 * apart. A title wider than `TITLE_WIDTH` keeps its first words and ends with
 * an ellipsis; a first word that is wider alone is cut by characters. No
 * title for a text with no word.
 */
export function titleLines(title: string, box: Box): TitleLines | undefined {
    const all = title.split(/\s+/u).filter((word) => word !== '')
    const words: string[] = []
    for (const word of all) {
        if (words.length === 0 && widthOf(word) > TITLE_WIDTH) {
            words.push(cutWord(word))
            break
        }
        if (words.length > 0 && widthOf([...words, word].join(' ')) > TITLE_WIDTH) {
            words[words.length - 1] = `${words.at(-1) ?? ''}…`
            break
        }
        words.push(word)
    }
    if (words.length === 0) return undefined
    const margin = Math.min(box.width, box.height) * TITLE_MARGIN
    const width = box.width - 2 * margin
    const height = box.height - 2 * margin
    const total = widthOf(words.join(' '))
    let best: TitleLines | undefined
    for (let count = 1; count <= Math.min(TITLE_LINES, words.length); count++) {
        let room = total / count
        let lines = wrapped(words, room)
        while (lines.length > count) {
            room *= 1.05
            lines = wrapped(words, room)
        }
        const widest = linesWidth(lines)
        const size = Math.floor(Math.min(width / widest, height / (lines.length * 1.2)))
        if (best === undefined || size > best.size) best = { size, lines }
    }
    return best !== undefined && best.size > 0 ? best : undefined
}

/** The smallest name of a group: its size near (the label above the group). */
export const GROUP_NAME = 20

/**
 * The size of the name of a group in the far view (D22): on one line as wide
 * as the group, at most a thirtieth of the width of the canvas and a quarter
 * of the height of the group, and never smaller than its size near.
 */
export function groupNameSize(name: string, group: Box, canvas: Box): number {
    const fit = Math.min((group.width * 0.9) / widthOf(name), canvas.width / 30, group.height / 4)
    return Math.max(GROUP_NAME, Math.floor(fit))
}
