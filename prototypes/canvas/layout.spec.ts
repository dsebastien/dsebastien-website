import { describe, expect, test } from 'bun:test'
import type { CanvasNode } from './canvas.ts'
import { arrowHead, edgeGeometry, facingSide } from './edges.ts'
import { drawingOrder, frameOf, readingOrder, type Placed } from './layout.ts'

function card(id: string, x: number, y: number, width = 200, height = 100): CanvasNode {
    return { id, type: 'text', text: id, x, y, width, height }
}

function group(id: string, x: number, y: number, width: number, height: number): CanvasNode {
    return { id, type: 'group', label: id, x, y, width, height }
}

/** The ids of an order, with the nodes of a group in brackets after it. */
function ids(placed: readonly Placed[]): string {
    return placed
        .map(({ node, inside }) => (inside.length === 0 ? node.id : `${node.id}[${ids(inside)}]`))
        .join(' ')
}

describe('frameOf', () => {
    test('the box around every node, with a margin', () => {
        expect(frameOf([card('a', -300, -100), card('b', 500, 400, 100, 50)], 40)).toEqual({
            x: -340,
            y: -140,
            width: 980,
            height: 630
        })
    })

    test('a canvas with no node has a small frame, not an endless one', () => {
        expect(frameOf([], 40)).toEqual({ x: -40, y: -40, width: 80, height: 80 })
    })
})

describe('readingOrder', () => {
    test('from the top to the bottom, and in a row from the left to the right', () => {
        const nodes = [card('c', 0, 300), card('b', 400, 20), card('a', 0, 0)]
        expect(ids(readingOrder(nodes))).toBe('a b c')
    })

    test('a node that starts in the upper half of the first node of a row is in that row', () => {
        const nodes = [card('right', 400, 40), card('left', 0, 0), card('below', 0, 60)]
        expect(ids(readingOrder(nodes))).toBe('left right below')
    })

    test('a group comes with the nodes inside it, before the node after it', () => {
        const nodes = [
            card('after', 0, 600),
            card('second', 300, 60),
            card('first', 20, 60),
            group('beds', 0, 0, 600, 300)
        ]
        expect(ids(readingOrder(nodes))).toBe('beds[first second] after')
    })

    test('a node is in the smallest group that holds its middle', () => {
        const nodes = [
            group('outer', 0, 0, 1000, 600),
            group('inner', 20, 20, 400, 300),
            card('deep', 40, 60),
            card('shallow', 600, 60)
        ]
        expect(ids(readingOrder(nodes))).toBe('outer[inner[deep] shallow]')
    })

    test('two nodes at one place keep the order of their ids', () => {
        expect(ids(readingOrder([card('b', 0, 0), card('a', 0, 0)]))).toBe('a b')
    })
})

describe('drawingOrder', () => {
    test('keeps the reading order of cards that do not overlap', () => {
        const [a, b, c] = [card('a', 0, 0), card('b', 300, 0), card('c', 0, 300)]
        expect(drawingOrder([a, b, c], [c, b, a]).map((node) => node.id)).toEqual(['a', 'b', 'c'])
    })

    test('draws a card after the card of the file that it lies on', () => {
        // The label is higher in the file, and before the picture in the reading order.
        const label = card('label', 20, 20, 100, 40)
        const picture = card('picture', 40, 40, 600, 400)
        const other = card('other', 800, 0)
        expect(
            drawingOrder([label, picture, other], [picture, other, label]).map((node) => node.id)
        ).toEqual(['picture', 'label', 'other'])
    })
})

describe('edgeGeometry', () => {
    const box = (x: number, y: number, width = 200, height = 100) => ({ x, y, width, height })
    const numbers = (path: string): number[] => (path.match(/-?\d+(?:\.\d+)?/gu) ?? []).map(Number)

    // The stub ends and the control points that Obsidian 1.15.1 draws, as the
    // tests of `@quartz-community/canvas-page` 1.1.7 recorded them.
    test.each([
        [box(0, 0), box(500, 300), 'right', 'left', [207, 50, 357, 50, 343, 350, 493, 350]],
        [box(0, 0), box(0, 700), 'bottom', 'top', [100, 107, 100, 257, 100, 543, 100, 693]],
        [box(500, 300), box(900, 0), 'top', 'bottom', [600, 293, 600, 143, 1000, 257, 1000, 107]],
        [box(500, 300), box(0, 700), 'bottom', 'left', [600, 407, 600, 557, -157, 750, -7, 750]]
    ] as const)(
        'draws the curve of Obsidian from %o to %o',
        (from, to, fromSide, toSide, expected) => {
            expect(numbers(edgeGeometry(from, to, fromSide, toSide).path).slice(2, 10)).toEqual([
                ...expected
            ])
        }
    )

    test('starts and ends on the border of its nodes', () => {
        const edge = edgeGeometry(box(0, 0), box(500, 300), 'right', 'left')
        expect(edge.start).toEqual({ x: 200, y: 50 })
        expect(edge.end).toEqual({ x: 500, y: 350 })
    })

    test('puts the label at the middle of the curve', () => {
        expect(edgeGeometry(box(0, 0), box(0, 700), 'bottom', 'top').middle).toEqual({
            x: 100,
            y: 400
        })
    })

    test('gives a box that holds the whole line, also where it turns beyond its nodes', () => {
        const { bounds } = edgeGeometry(box(0, 0), box(900, 0), 'right', 'right')
        expect(bounds).toEqual({ x: 200, y: 50, width: 1057, height: 0 })
    })

    test('an end with no side takes the side that faces the other node', () => {
        expect(facingSide(box(0, 0), box(400, 0))).toBe('right')
        expect(facingSide(box(0, 0), box(0, -300))).toBe('top')
        const edge = edgeGeometry(box(0, 0), box(500, 300))
        expect([edge.fromSide, edge.toSide]).toEqual(['bottom', 'top'])
    })

    test('an arrow head points into the side that it ends on', () => {
        // On a left side the tip is on the border and the base is outside, to the left.
        expect(arrowHead({ x: 500, y: 350 }, 'left')).toBe('M 500 350 L 488 344 L 488 356 Z')
        expect(arrowHead({ x: 100, y: 0 }, 'top')).toBe('M 100 0 L 106 -12 L 94 -12 Z')
    })
})
