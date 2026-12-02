import { describe, expect, test } from 'bun:test'
import type { Element } from 'hast'
import { fromHtml } from 'hast-util-from-html'
import { selectAll } from 'hast-util-select'
import { toText } from 'hast-util-to-text'
import type { Canvas } from './cleaned.ts'
import { NOT_PUBLISHED, renderCanvas } from './render.ts'

// The second review of issue 167: the HTML of a card on the board
// (`onBoard()` of `render.ts`) at the seam of the page, with HTML as the page
// step could write it. Invented names only.

function rendered(html: string): Element {
    const canvas: Canvas = {
        nodes: [
            { id: 't', type: 'text', text: 'raw', x: 0, y: 0, width: 300, height: 200 },
            { id: 'w', type: 'withheld', x: 400, y: 0, width: 200, height: 200 }
        ],
        edges: []
    }
    const page = renderCanvas(canvas, {
        title: 'Pond plan',
        cardOf: () => ({ title: 'raw', html })
    })
    return {
        type: 'element',
        tagName: 'div',
        properties: {},
        children: fromHtml(page, { fragment: true }).children as Element['children']
    }
}

function forms(html: string): { board: Element; list: Element; page: Element } {
    const page = rendered(html)
    const [board] = selectAll('[data-cv-board] foreignObject > div', page)
    const [list] = selectAll('[data-cv-list] [data-note-body]', page)
    if (board === undefined || list === undefined) throw new Error('no card')
    return { board, list, page }
}

describe('the HTML of a card on the board (onBoard, second review of issue 167)', () => {
    test('stray closing tags cannot leave the foreignObject of the card', () => {
        const { page } = forms(
            '<p>Pond</p></div></foreignObject></svg><div class="fixed inset-0">over</div>'
        )
        const [svg] = selectAll('[data-cv-picture]', page)
        expect(svg).toBeDefined()
        // Every element of the card stays inside its foreignObject.
        const outside = selectAll('[data-cv-board] .fixed', page).filter(
            (element) => !selectAll('foreignObject .fixed', page).includes(element)
        )
        expect(outside).toHaveLength(0)
        expect(selectAll('[data-cv-board] foreignObject', page)).toHaveLength(1)
    })

    test('a value with ">" and a class that only contains "sr-only" stay on the board', () => {
        const { board } = forms(
            '<p title="a > b" class="not-sr-only">Lily <span class="sm:not-sr-only">pads</span></p>'
        )
        expect(toText(board)).toContain('Lily pads')
        expect(selectAll('[title="a > b"]', board)).toHaveLength(1)
    })

    test('two marks on one line go, the words between them stay', () => {
        const { board, list } = forms(
            '<p>Reeds<sup><a href="#fn-1" data-footnote-ref>1</a></sup> and rushes<sup><a href="#fn-2" data-footnote-ref>2</a></sup> grow.</p>'
        )
        expect(toText(board)).toBe('Reeds and rushes grow.')
        expect(toText(list)).toContain('Reeds1 and rushes2 grow.')
    })

    test('every word of the board is in the list, and the words the board lost are in the list', () => {
        const html =
            '<p>Dig <span class="sr-only">quietly</span> the pond <sup>see <a data-footnote-ref href="#f">1</a> here</sup>.</p><section data-footnotes><ol><li id="f">Clay soil.</li></ol></section>'
        const { board, list } = forms(html)
        const words = (element: Element): string[] =>
            toText(element)
                .split(/\W+/u)
                .filter((word) => word !== '')
        const listed = new Set(words(list))
        for (const word of words(board)) expect(listed.has(word)).toBe(true)
        for (const word of ['quietly', 'see', 'here', 'Clay', 'soil'])
            expect(listed.has(word)).toBe(true)
    })

    test('no id reaches the board, also in nested elements', () => {
        const { board } = forms('<div id="a"><p id="b"><em id="c">Frogs</em></p></div>')
        expect(selectAll('[id]', board)).toHaveLength(0)
        expect(toText(board)).toBe('Frogs')
    })

    test('a withheld card is the quiet chip and nothing else, on the board and in the list', () => {
        const { page } = forms('<p>Pond</p>')
        const chips = selectAll('[data-canvas-chip]', page)
        expect(chips).toHaveLength(1)
        expect(toText(page)).toContain(NOT_PUBLISHED)
    })
})
