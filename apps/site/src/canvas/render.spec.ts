import { describe, expect, test } from 'bun:test'
import type { Element } from 'hast'
import { fromHtml } from 'hast-util-from-html'
import { selectAll } from 'hast-util-select'
import type { Canvas } from './cleaned.ts'
import { EMPTY_CARD, NOT_PUBLISHED, renderCanvas, type CardOf } from './render.ts'

const CANVAS: Canvas = {
    nodes: [
        { id: 'g', type: 'group', label: 'North <bed>', x: -20, y: -20, width: 700, height: 300 },
        { id: 't', type: 'text', text: 'Sow beans', x: 0, y: 0, width: 200, height: 60 },
        { id: 'w', type: 'withheld', x: 400, y: 0, width: 200, height: 200, color: '1' },
        { id: 'e', type: 'text', text: '  ', x: 0, y: 600, width: 50, height: 50 },
        { id: 'lone', type: 'text', text: '', x: 300, y: 600, width: 50, height: 50 },
        { id: 'l', type: 'link', url: 'https://example.org/', x: 0, y: 400, width: 200, height: 60 }
    ],
    edges: [
        { id: 'e1', fromNode: 't', toNode: 'w', label: 'costs', color: '#ff0000' },
        { id: 'e2', fromNode: 'l', toNode: 'e' }
    ]
}

const cardOf: CardOf = (node) =>
    node.type === 'text'
        ? { title: node.text, html: `<p id="x">${node.text}</p>` }
        : { title: 'example.org', html: '<a href="https://example.org/">example.org</a>' }

function page(canvas: Canvas = CANVAS): Element {
    const root = fromHtml(renderCanvas(canvas, { title: 'Garden plan', cardOf }), {
        fragment: true
    })
    return {
        type: 'element',
        tagName: 'div',
        properties: {},
        children: root.children as Element['children']
    }
}

describe('the page of a canvas, with no script (D11)', () => {
    test('the board is one SVG with the frame of the canvas, and every place is an attribute', () => {
        const svgs = selectAll('svg:not([aria-hidden])', page())

        expect(svgs).toHaveLength(1)
        expect(svgs[0]?.properties['viewBox']).toBe('-68 -68 796 766')
        expect(selectAll('[style]', page())).toHaveLength(0)
    })

    test('a card is HTML at the place of its node', () => {
        const cards = selectAll('foreignObject', page())

        expect(cards.map((card) => card.properties['x'])).toEqual(['0', '0', '0', '300'])
        expect(selectAll('foreignObject p', page())[0]?.properties['id']).toBeUndefined()
    })

    test('a withheld card is a small chip with the words "Not published", in the middle of its box', () => {
        const html = renderCanvas(CANVAS, { title: 'Garden plan', cardOf })
        const chips = selectAll('[data-canvas-chip]', page())

        expect(chips).toHaveLength(1)
        // On the board, as the chip of the list, and as the name of the card that an edge leads to.
        expect(html.split(NOT_PUBLISHED)).toHaveLength(4)
        expect(chips[0]?.properties['x']).toBe('430')
        expect(chips[0]?.properties['y']).toBe('82')
    })

    test('an edge ends on the chip, with its label and its color as attributes', () => {
        const edges = selectAll('[data-canvas-edge]', page())

        expect(edges).toHaveLength(2)
        expect(String(edges[0]?.properties['d'])).toEndWith(' 430,100')
        expect(edges[0]?.properties['stroke']).toBe('#ff0000')
    })

    test('the list has the cards in the reading order, each with where it leads', () => {
        const items = selectAll('[data-cv-list] > li', page())

        expect(items.map((item) => item.properties['id'])).toEqual([
            'canvas-card-1',
            'canvas-card-2',
            'canvas-card-3',
            'canvas-card-4',
            'canvas-card-5'
        ])
        const text = renderCanvas(CANVAS, { title: 'Garden plan', cardOf })
        expect(text).toContain('North &lt;bed&gt;')
        expect(text).toContain(`<a href="#canvas-card-3">${NOT_PUBLISHED}</a>`)
    })

    test('a card with no text is left out of the list unless an edge names it', () => {
        const text = renderCanvas(CANVAS, { title: 'Garden plan', cardOf })

        expect(text.split(EMPTY_CARD).length - 1).toBe(2)
        expect(selectAll('[data-cv-list] > li', page()).length).toBe(5)
    })

    test('a hexadecimal color of a node is an attribute; any other text is no attribute', () => {
        const canvas: Canvas = {
            nodes: [
                {
                    id: 'a',
                    type: 'text',
                    text: 'A',
                    x: 0,
                    y: 0,
                    width: 10,
                    height: 10,
                    color: '#00ff00'
                },
                {
                    id: 'b',
                    type: 'text',
                    text: 'B',
                    x: 20,
                    y: 0,
                    width: 10,
                    height: 10,
                    color: 'red" onload="x'
                }
            ],
            edges: []
        }
        const html = renderCanvas(canvas, { title: 'C', cardOf })

        expect(html).toContain('stroke="#00ff00"')
        expect(html).not.toContain('onload')
    })
})

describe('the images of the page of a canvas', () => {
    test('the first image of the list loads at once with a high priority; the board stays lazy', () => {
        const canvas: Canvas = {
            nodes: [
                { id: 'a', type: 'text', text: 'A', x: 0, y: 0, width: 10, height: 10 },
                { id: 'b', type: 'text', text: 'B', x: 0, y: 20, width: 10, height: 10 }
            ],
            edges: []
        }
        const html = renderCanvas(canvas, {
            title: 'C',
            cardOf: (node) => ({
                title: node.id,
                html: '<img src="/x.png" alt="" loading="lazy" decoding="async">'
            })
        })
        const images = html.match(/<img\b[^>]*>/gu) ?? []

        expect(images).toHaveLength(4)
        expect(images[0]).toBe('<img src="/x.png" alt="" decoding="async" fetchpriority="high">')
        expect(images.slice(1).every((image) => image.includes('loading="lazy"'))).toBe(true)
    })
})

describe('the links of the cards', () => {
    test('the list and the board hold every link of a card, as text of a note (issue 167)', () => {
        expect(selectAll('[data-cv-board] [data-note-body] a', page())).toHaveLength(1)
        expect(selectAll('[data-cv-list] [data-note-body] a', page())).toHaveLength(1)
    })
})

describe('the bar of the board (issue 167)', () => {
    test('four buttons with names, hidden until the script shows them', () => {
        const bars = selectAll('[data-cv-board] [data-cv-full] > [data-cv-controls]', page())
        const names = selectAll('[data-cv-controls] button', page()).map(
            (button) => button.properties['ariaLabel']
        )

        expect(bars).toHaveLength(1)
        expect(bars[0]?.properties['hidden']).toBe(true)
        expect(names).toEqual(['Zoom out', 'Zoom in', 'Show the whole canvas', 'Full screen'])
        // The full screen is a toggle with one name (R122).
        expect(
            selectAll('[data-cv-fullscreen]', page()).map(
                (button) => button.properties['ariaPressed']
            )
        ).toEqual(['false'])
    })

    test('a card on the board has no clip of its own, which WebKit would draw at a wrong place', () => {
        const cards = selectAll('foreignObject > div', page())

        expect(cards.length).toBeGreaterThan(0)
        expect(
            cards.every((card) => !String(card.properties['className']).includes('overflow'))
        ).toBe(true)
    })

    test('the picture and its bar go full screen together, as a graph does', () => {
        const full = selectAll('[data-cv-board] > [data-cv-full].local-graph-view', page())

        expect(full).toHaveLength(1)
        expect(selectAll('[data-cv-full] > svg[data-cv-picture]', page())).toHaveLength(1)
    })
})

describe('the switch and the colors (R133)', () => {
    test('two radio buttons with no choice come before the list and the board', () => {
        const html = renderCanvas(CANVAS, { title: 'Garden plan', cardOf })
        const radios = selectAll('.cv-view > input[type="radio"]', page())

        expect(radios.map((radio) => radio.properties['id'])).toEqual(['cv-board', 'cv-list'])
        expect(radios.every((radio) => radio.properties['checked'] === undefined)).toBe(true)
        expect(html.indexOf('cv-list mt-6')).toBeLessThan(html.indexOf('cv-board mt-6'))
        expect(html.indexOf('id="cv-list"')).toBeLessThan(html.indexOf('cv-list mt-6'))
    })

    test('a preset color is the class of its token, on the line of a card and of an edge', () => {
        const canvas: Canvas = {
            nodes: [
                { id: 'a', type: 'text', text: 'A', x: 0, y: 0, width: 10, height: 10, color: '4' },
                { id: 'b', type: 'text', text: 'B', x: 50, y: 0, width: 10, height: 10, color: '7' }
            ],
            edges: [{ id: 'e', fromNode: 'a', toNode: 'b', color: '2' }]
        }
        const html = renderCanvas(canvas, { title: 'C', cardOf })

        expect(html).toContain('class="cv-c4"')
        expect(html).toContain('<g class="cv-c2">')
        expect(html).not.toContain('canvas-c7')
    })
})
