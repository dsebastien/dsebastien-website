import { describe, expect, test } from 'bun:test'
import { jsonCanvasFindings } from './json-canvas.ts'

// The check of JSON Canvas 1.0 that the tests of the file of a canvas use (issue 189).

const BOX = { x: 0, y: -10, width: 200, height: 100 }

describe('the check of JSON Canvas 1.0', () => {
    test('finds nothing in a valid canvas, and in an empty one', () => {
        const canvas = {
            nodes: [
                { id: 'g', type: 'group', label: 'Beds', backgroundStyle: 'cover', ...BOX },
                { id: 't', type: 'text', text: 'Sow', color: '4', ...BOX },
                { id: 'f', type: 'file', file: 'Beds.md', subpath: '#North', ...BOX },
                { id: 'l', type: 'link', url: 'https://example.org/', color: '#a0B1c2', ...BOX }
            ],
            edges: [
                { id: 'e', fromNode: 't', fromSide: 'top', toNode: 'l', toEnd: 'arrow', label: 'x' }
            ]
        }
        expect(jsonCanvasFindings(JSON.stringify(canvas))).toEqual([])
        expect(jsonCanvasFindings('{}')).toEqual([])
    })

    test('names what breaks the specification', () => {
        expect(jsonCanvasFindings('[')).toEqual(['the text is not JSON'])
        expect(
            jsonCanvasFindings(
                JSON.stringify({
                    nodes: [
                        { id: 'a', type: 'withheld', ...BOX },
                        { id: 'b', type: 'text', ...BOX, x: 1.5 },
                        { id: 'b', type: 'link', url: 'u', path: 'p', ...BOX }
                    ],
                    edges: [{ id: 'e', fromNode: 'b', toNode: 'z', toSide: 'up' }]
                })
            )
        ).toEqual([
            'node 0: the type withheld is not a type of node',
            'node 1: x is not an integer',
            'node 1: text is not a text',
            'node 2: the id b is not unique',
            'node 2: the key path is not of a link node',
            'edge 0: toNode is no node of the canvas',
            'edge 0: toSide is not a side'
        ])
    })
})
