import { describe, expect, test } from 'bun:test'
import type { CanvasNode } from './cleaned.ts'
import { chipBox, drawingOrder, edgePath, frameOf, readingOrder } from './layout.ts'

const text = (id: string, x: number, y: number, width = 100, height = 50): CanvasNode => ({
    id,
    type: 'text',
    text: id,
    x,
    y,
    width,
    height
})
const group = (id: string, x: number, y: number, width: number, height: number): CanvasNode => ({
    id,
    type: 'group',
    x,
    y,
    width,
    height
})

describe('the layout of a board (D12, D26)', () => {
    test('the frame holds every node with a margin', () => {
        expect(frameOf([text('a', 0, 0), text('b', 300, -100)], 10)).toEqual({
            x: -10,
            y: -110,
            width: 420,
            height: 170
        })
    })

    test('the reading order goes from the top to the bottom, then from the left to the right, a group with the nodes inside it', () => {
        const nodes = [
            text('below', 0, 500),
            group('g', 400, 0, 400, 300),
            text('in-right', 600, 50),
            text('in-left', 420, 50),
            text('left', 0, 0)
        ]

        expect(readingOrder(nodes).map((node) => node.id)).toEqual([
            'left',
            'g',
            'in-left',
            'in-right',
            'below'
        ])
    })

    test('a node is in the smallest group that holds its middle', () => {
        const nodes = [
            group('outer', 0, 0, 1000, 1000),
            group('inner', 100, 100, 300, 300),
            text('a', 150, 150),
            text('b', 600, 600)
        ]

        expect(readingOrder(nodes).map((node) => node.id)).toEqual(['outer', 'inner', 'a', 'b'])
    })

    test('where two cards overlap, the lower one of the file is drawn first', () => {
        const picture = text('picture', 0, 100, 400, 300)
        const label = text('label', 50, 0, 100, 150)
        const reading = readingOrder([picture, label])

        expect(reading.map((node) => node.id)).toEqual(['label', 'picture'])
        expect(drawingOrder(reading, [picture, label]).map((node) => node.id)).toEqual([
            'picture',
            'label'
        ])
    })

    test('the chip of a withheld card is in the middle of its box, never larger than it', () => {
        expect(chipBox({ x: 0, y: 0, width: 400, height: 200 })).toEqual({
            x: 130,
            y: 82,
            width: 140,
            height: 36
        })
        expect(chipBox({ x: 0, y: 0, width: 100, height: 20 })).toEqual({
            x: 0,
            y: 0,
            width: 100,
            height: 20
        })
    })

    test('an edge leaves and reaches the middle of a side, with the curve of Obsidian', () => {
        const edge = edgePath(
            { x: 0, y: 0, width: 100, height: 50 },
            { x: 300, y: 0, width: 100, height: 50 }
        )

        expect(edge.d).toBe('M100,25 C250,25 150,25 300,25')
        expect(edge.toSide).toBe('left')
        expect(edge.middle).toEqual({ x: 200, y: 25 })
    })
})
