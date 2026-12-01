import { describe, expect, test } from 'bun:test'
import { readCanvas, shownCanvas } from './canvas.ts'

const box = { x: 0, y: 0, width: 200, height: 100 }

function canvasText(nodes: unknown[], edges: unknown[] = []): string {
    return JSON.stringify({ nodes, edges })
}

describe('readCanvas', () => {
    test('reads the four kinds of node and an edge of JSON Canvas 1.0', () => {
        const canvas = readCanvas(
            canvasText(
                [
                    { id: 'g', type: 'group', label: 'Beds', ...box, color: '4' },
                    { id: 't', type: 'text', text: '# North', ...box, color: '#7C3AED' },
                    { id: 'f', type: 'file', file: 'Garden/Compost.md', subpath: '#Heap', ...box },
                    { id: 'l', type: 'link', url: 'https://garden.example/', ...box }
                ],
                [
                    {
                        id: 'e',
                        fromNode: 't',
                        fromSide: 'right',
                        fromEnd: 'arrow',
                        toNode: 'f',
                        toSide: 'left',
                        toEnd: 'none',
                        color: '1',
                        label: 'feeds'
                    }
                ]
            )
        )
        expect(canvas.nodes.map((node) => node.type)).toEqual(['group', 'text', 'file', 'link'])
        expect(canvas.nodes[1]).toEqual({
            id: 't',
            type: 'text',
            text: '# North',
            ...box,
            color: '#7c3aed'
        })
        expect(canvas.nodes[2]).toEqual({
            id: 'f',
            type: 'file',
            file: 'Garden/Compost.md',
            subpath: '#Heap',
            ...box
        })
        expect(canvas.edges).toEqual([
            {
                id: 'e',
                fromNode: 't',
                fromSide: 'right',
                fromEnd: 'arrow',
                toNode: 'f',
                toSide: 'left',
                toEnd: 'none',
                color: '1',
                label: 'feeds'
            }
        ])
    })

    test('a canvas with no list of nodes or edges is an empty canvas', () => {
        expect(readCanvas('{}')).toEqual({ nodes: [], edges: [] })
    })

    test('refuses a text that is not a canvas', () => {
        expect(() => readCanvas('not json')).toThrow('not JSON')
        expect(() => readCanvas('[]')).toThrow('not a canvas')
        expect(() => readCanvas('{"nodes":{}}')).toThrow('not a canvas')
    })

    test('keeps only the keys that it knows: a key of a plugin never leaves with the canvas', () => {
        const canvas = readCanvas(
            canvasText([
                { id: 't', type: 'text', text: 'a', ...box, portalTo: 'Private/Plan.canvas' }
            ])
        )
        expect(JSON.stringify(canvas)).not.toContain('Private')
    })

    test('drops a node of a kind that it does not know, and the edges of that node', () => {
        const canvas = readCanvas(
            canvasText(
                [
                    { id: 't', type: 'text', text: 'a', ...box },
                    { id: 'p', type: 'portal', file: 'Private/Plan.canvas', ...box }
                ],
                [{ id: 'e', fromNode: 't', toNode: 'p' }]
            )
        )
        expect(canvas.nodes.map((node) => node.id)).toEqual(['t'])
        expect(canvas.edges).toEqual([])
    })

    test('drops a node with no place, no size or a second use of an id', () => {
        const canvas = readCanvas(
            canvasText([
                { id: 'a', type: 'text', text: 'a', ...box },
                { id: 'a', type: 'text', text: 'again', ...box },
                { id: 'b', type: 'text', text: 'b', x: 0, y: 0, width: 0, height: 10 },
                { id: 'c', type: 'text', text: 'c', x: 'left', y: 0, width: 10, height: 10 },
                { id: 'd', type: 'file', ...box },
                { id: 'e', type: 'link', url: 7, ...box }
            ])
        )
        expect(canvas.nodes).toEqual([{ id: 'a', type: 'text', text: 'a', ...box }])
    })

    test('drops a color, a side or an end in another form, and keeps the node or the edge', () => {
        const canvas = readCanvas(
            canvasText(
                [
                    { id: 'a', type: 'text', text: 'a', ...box, color: 'red" onload="x' },
                    { id: 'b', type: 'text', text: 'b', ...box, color: '7' }
                ],
                [
                    {
                        id: 'e',
                        fromNode: 'a',
                        toNode: 'b',
                        fromSide: 'middle',
                        toEnd: 'dot',
                        color: '#12'
                    }
                ]
            )
        )
        expect(canvas.nodes.every((node) => node.color === undefined)).toBe(true)
        expect(canvas.edges).toEqual([{ id: 'e', fromNode: 'a', toNode: 'b' }])
    })

    test('reads a place that is no whole number as the nearest one', () => {
        const [node] = readCanvas(
            canvasText([
                { id: 'a', type: 'text', text: 'a', x: 10.6, y: -0.4, width: 99.5, height: 50 }
            ])
        ).nodes
        expect(node).toMatchObject({ x: 11, y: 0, width: 100, height: 50 })
    })
})

describe('shownCanvas', () => {
    const canvas = readCanvas(
        canvasText(
            [
                {
                    id: 'g',
                    type: 'group',
                    ...box,
                    background: 'Private/Plot map.png',
                    backgroundStyle: 'cover'
                },
                {
                    id: 'p',
                    type: 'file',
                    file: 'Private/Neighbour.md',
                    subpath: '#Money',
                    ...box,
                    color: '1'
                },
                { id: 'n', type: 'file', file: 'Garden/Compost.md', ...box },
                { id: 't', type: 'text', text: 'North bed', ...box }
            ],
            [{ id: 'e', fromNode: 'p', toNode: 'n', label: 'see also' }]
        )
    )
    const shown = shownCanvas(canvas, (path) => path === 'Garden/Compost.md')

    test('a card of a file that is not shown keeps its box and its color, and nothing else', () => {
        expect(shown.nodes[1]).toEqual({ id: 'p', type: 'withheld', ...box, color: '1' })
    })

    test('no path and no heading of a file that is not shown is left', () => {
        const text = JSON.stringify(shown)
        expect(text).not.toContain('Private')
        expect(text).not.toContain('Neighbour')
        expect(text).not.toContain('Money')
        expect(text).not.toContain('Plot map')
    })

    test('a card of a file that is shown, a text card and the edges stay as they are', () => {
        expect(shown.nodes[2]).toEqual(canvas.nodes[2])
        expect(shown.nodes[3]).toEqual(canvas.nodes[3])
        expect(shown.edges).toEqual(canvas.edges)
    })

    test('a group keeps its box and its label without the image that is not shown', () => {
        expect(shown.nodes[0]).toEqual({ id: 'g', type: 'group', ...box })
    })

    test('a canvas that is filtered a second time stays the same', () => {
        expect(shownCanvas(shown, () => false).nodes[1]).toEqual(shown.nodes[1])
    })

    test('reads its own form again: a card that is not shown stays one', () => {
        expect(readCanvas(JSON.stringify(shown)).nodes[1]).toEqual(shown.nodes[1])
    })
})
