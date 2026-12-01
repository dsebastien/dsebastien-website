import { describe, expect, test } from 'bun:test'
import { readCanvas, type Canvas } from './canvas.ts'
import { EMPTY_CARD, NOT_PUBLISHED, renderCanvas, type CanvasContext } from './render.ts'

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
        // The hint of the wheel waits for the script: without one, nothing zooms.
        expect(embed).toContain('<span class="canvas-hint" data-canvas-hint hidden>')
        expect(embed).not.toContain('canvas-switch')
        expect(embed).not.toContain('canvas-reading')
        expect(embed).not.toContain('data-canvas-controls')
        // The pictures are made on the page of the canvas, which the embed links to.
        expect(embed).not.toContain('data-canvas-export')
        // The ids of a page are in the list form only.
        expect(embed).not.toMatch(/\sid="/u)
    })

    test('a very wide canvas shows whole too, and its labels grow with it', () => {
        const wide = renderCanvas(
            canvasOf(
                [
                    { id: 'g', type: 'group', label: 'Beds', x: 0, y: 0, width: 3000, height: 400 },
                    {
                        id: 'n',
                        type: 'group',
                        label: 'A narrow group',
                        x: 4000,
                        y: 0,
                        width: 300,
                        height: 400
                    },
                    { id: 'a', type: 'text', text: 'a', x: 100, y: 100, ...box },
                    { id: 'b', type: 'text', text: 'b', x: 8800, y: 100, ...box }
                ],
                [{ id: 'e', fromNode: 'a', toNode: 'b', label: 'far' }]
            ),
            context()
        )
        // 9,000 px of nodes: a label of a group is 100 px. The label of an edge keeps its size.
        expect(wide).toContain('viewBox="-180 -180 9360 760" width="9360" height="760"')
        expect(wide).toContain('font-size="100">Beds</text>')
        expect(wide).toContain('>far</text>')
        expect(wide.match(/font-size=/gu)).toHaveLength(2)
        // A label is never wider than its group: 300 px for 14 letters.
        expect(wide).toContain('font-size="35">A narrow group</text>')
    })

    test('the list leaves out a card with no text, unless an edge names it', () => {
        const out = renderCanvas(
            canvasOf(
                [
                    { id: 'shape', type: 'text', text: '  ', x: 0, y: 0, ...box, color: '3' },
                    { id: 'hub', type: 'text', text: '', x: 300, y: 0, ...box },
                    { id: 'a', type: 'text', text: 'Words', x: 600, y: 0, ...box }
                ],
                [{ id: 'e', fromNode: 'a', toNode: 'hub' }]
            ),
            context()
        )
        // The board keeps the three boxes, the list has two cards.
        expect(out.match(/<foreignObject/gu)).toHaveLength(3)
        expect(out.match(/<li class="canvas-list-item/gu)).toHaveLength(2)
        expect(out).toContain(`Leads to <a href="#canvas-2">${EMPTY_CARD}</a>.`)
    })

    test('a card that lies on another card is drawn after it', () => {
        const out = renderCanvas(
            canvasOf([
                {
                    id: 'picture',
                    type: 'text',
                    text: 'Large card',
                    x: 40,
                    y: 40,
                    width: 600,
                    height: 400
                },
                {
                    id: 'label',
                    type: 'text',
                    text: 'Small label',
                    x: 20,
                    y: 20,
                    width: 100,
                    height: 40
                }
            ]),
            context({ form: 'embed' })
        )
        expect(out.indexOf('Large card')).toBeLessThan(out.indexOf('Small label'))
    })

    test('the page has the menu of the pictures and a place for its message', () => {
        for (const action of ['copy-png', 'copy-svg', 'download-png', 'download-svg']) {
            expect(html).toContain(`data-canvas-export="${action}"`)
        }
        expect(html).toContain('<p class="canvas-message" role="status" data-canvas-message></p>')
        expect(html).toContain('data-canvas-title="Garden plan"')
        // The frame of the whole canvas, which a zoom does not change.
        expect(html).toContain('data-canvas-frame="-48 -48 596 596"')
    })

    test('a small canvas keeps the usual size of its labels', () => {
        expect(html).not.toContain('font-size=')
    })

    test('the frame holds an edge that leaves the box of the nodes', () => {
        const out = renderCanvas(
            canvasOf(
                [
                    { id: 'a', type: 'text', text: 'a', x: 0, y: 0, ...box },
                    { id: 'b', type: 'text', text: 'b', x: 400, y: 0, ...box }
                ],
                [{ id: 'e', fromNode: 'a', fromSide: 'right', toNode: 'b', toSide: 'right' }]
            ),
            context()
        )
        // The line turns beyond the right side of the second node: 7 px of stub and 150 px of curve.
        expect(out).toContain('viewBox="-48 -48 853 196"')
    })
})
