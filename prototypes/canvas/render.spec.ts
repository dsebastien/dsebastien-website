import { describe, expect, test } from 'bun:test'
import { readCanvas, type Canvas } from './canvas.ts'
import { NOT_PUBLISHED, renderCanvas, type CanvasContext } from './render.ts'

function canvasOf(nodes: unknown[], edges: unknown[] = []): Canvas {
    return readCanvas(JSON.stringify({ nodes, edges }))
}

function context(over: Partial<CanvasContext> = {}): CanvasContext {
    return {
        prefix: 'canvas',
        title: 'Garden plan',
        form: 'page',
        href: '/Garden+plan.canvas',
        textOf: (node) => `<p>${node.text}</p>`,
        fileOf: (node) =>
            node.file === 'Garden/Compost.md'
                ? {
                      kind: 'note',
                      title: 'Compost',
                      href: '/Garden/Compost',
                      html: '<p>A heap.</p>'
                  }
                : undefined,
        ...over
    }
}

const box = { width: 200, height: 100 }
const canvas = canvasOf(
    [
        { id: 'low', type: 'text', text: 'Low card', x: 0, y: 400, ...box },
        { id: 'note', type: 'file', file: 'Garden/Compost.md', x: 300, y: 0, ...box, color: '4' },
        { id: 'top', type: 'text', text: 'Top card', x: 0, y: 0, ...box, color: '#e5007d' },
        {
            id: 'secret',
            type: 'file',
            file: 'Private/Neighbour.md',
            subpath: '#Money',
            x: 300,
            y: 400,
            ...box
        }
    ],
    [
        { id: 'a', fromNode: 'top', toNode: 'note', label: 'feeds', color: '1' },
        { id: 'b', fromNode: 'low', toNode: 'secret', toEnd: 'none', color: '#00aa88' }
    ]
)
const html = renderCanvas(canvas, context())

describe('renderCanvas', () => {
    test('writes no style attribute: the policy of the pages refuses one', () => {
        expect(html).not.toMatch(/\sstyle=/u)
    })

    test('a file card that the build refuses shows as a note that is not published, with no path', () => {
        expect(html).toContain(NOT_PUBLISHED)
        expect(html).not.toContain('Private')
        expect(html).not.toContain('Neighbour')
        expect(html).not.toContain('Money')
    })

    test('the board places each card with attributes of SVG', () => {
        expect(html).toContain('viewBox="-48 -48 596 596"')
        expect(html).toContain('<foreignObject x="300" y="0" width="200" height="100">')
    })

    test('the board and the list hold the cards in the reading order', () => {
        // The text of each card, not its name in the sentence of an edge.
        const order = [
            ...html.matchAll(/<p>(?:Top card|A heap\.|Low card)<\/p>|canvas-withheld-text/gu)
        ].map(([found]) => found)
        const reading = [
            '<p>Top card</p>',
            '<p>A heap.</p>',
            '<p>Low card</p>',
            'canvas-withheld-text'
        ]
        expect(order).toEqual([...reading, ...reading])
    })

    test('the list says where each edge leads, with a link to the card', () => {
        expect(html).toContain('Leads to <a href="#canvas-2">Compost</a> (feeds).')
        expect(html).toContain(`Linked with <a href="#canvas-4">${NOT_PUBLISHED}</a>.`)
        expect(html).toContain('<li class="canvas-list-item canvas-color-4" id="canvas-2">')
    })

    test('a preset color is a class, and a color of the author an attribute of SVG', () => {
        expect(html).toContain('<g class="canvas-edge canvas-color-1">')
        expect(html).toContain('stroke="#00aa88"')
        expect(html).toContain('<g class="canvas-node canvas-node-text canvas-custom">')
        expect(html).toContain('stroke="#e5007d" fill="#e5007d"')
    })

    test('an edge has an arrow at its end unless the canvas says none', () => {
        expect(html.match(/class="canvas-edge-head"/gu)).toHaveLength(1)
    })

    test('a text of the canvas is never markup', () => {
        const out = renderCanvas(
            canvasOf(
                [
                    {
                        id: 'g',
                        type: 'group',
                        label: '<script>alert(1)</script>',
                        x: 0,
                        y: 0,
                        width: 900,
                        height: 400
                    },
                    { id: 'l', type: 'link', url: 'javascript:alert(1)', x: 20, y: 20, ...box },
                    {
                        id: 'm',
                        type: 'link',
                        url: 'https://garden.example/"><b>',
                        x: 320,
                        y: 20,
                        ...box
                    }
                ],
                [{ id: 'e', fromNode: 'l', toNode: 'm', label: '<img src=x>' }]
            ),
            context()
        )
        expect(out).not.toContain('<script>')
        expect(out).not.toContain('<img src=x>')
        expect(out).not.toContain('<b>')
        expect(out).not.toContain('href="javascript:')
    })

    test('an embed is the board with a link to the page: no switch, no list, no button', () => {
        const embed = renderCanvas(canvas, context({ form: 'embed', prefix: 'canvas-1' }))
        expect(embed).toContain('<a href="/Garden+plan.canvas">Open the canvas “Garden plan”</a>')
        expect(embed).not.toContain('canvas-switch')
        expect(embed).not.toContain('canvas-reading')
        expect(embed).not.toContain('data-canvas-controls')
        // The ids of a page are in the list form only.
        expect(embed).not.toMatch(/\sid="/u)
    })

    test('a very wide canvas keeps 60 percent of its size, and its box scrolls', () => {
        const wide = renderCanvas(
            canvasOf([
                { id: 'a', type: 'text', text: 'a', x: 0, y: 0, ...box },
                { id: 'b', type: 'text', text: 'b', x: 4704, y: 0, ...box }
            ]),
            context()
        )
        expect(wide).toContain('class="canvas-board canvas-board-scroll"')
        expect(wide).toContain('viewBox="-48 -48 5000 196" width="3000" height="118"')
    })
})
