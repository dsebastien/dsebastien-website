import { describe, expect, test } from 'bun:test'
import type { Element } from 'hast'
import { fromHtml } from 'hast-util-from-html'
import { selectAll } from 'hast-util-select'
import { toText } from 'hast-util-to-text'
import type { Canvas } from './cleaned.ts'
import { chipBox } from './layout.ts'
import { EMPTY_CARD, NOT_PUBLISHED, renderCanvas, type CardOf } from './render.ts'

// The attack review of issue 176 (a selected card lit with its edges and its
// neighbors): what the ticket adds to the HTML of a canvas page, the numbers
// of the ends of each edge (`data-cv-ends`) and the description of a card
// (`aria-describedby`), at the seam of the page (`renderCanvas()`). Invented
// names only.

/**
 * A canvas whose drawing order is not its reading order: cards that overlap
 * (a later layer covers an earlier one), withheld cards between them, a
 * group with a label, a group with none, and edges to each kind of end.
 */
const CANVAS: Canvas = {
    nodes: [
        { id: 'zone', type: 'group', label: 'Wet zone', x: -40, y: -40, width: 900, height: 500 },
        { id: 'bare', type: 'group', x: 1000, y: -40, width: 400, height: 300 },
        { id: 'top', type: 'text', text: 'Reed bed', x: 300, y: 0, width: 200, height: 120 },
        { id: 'hid1', type: 'withheld', x: 0, y: 0, width: 200, height: 120 },
        { id: 'under', type: 'text', text: 'Clay layer', x: 0, y: 0, width: 220, height: 140 },
        { id: 'over', type: 'text', text: 'Sand layer', x: 100, y: 60, width: 220, height: 140 },
        { id: 'hid2', type: 'withheld', x: 600, y: 200, width: 200, height: 120, color: '3' },
        {
            id: 'link',
            type: 'link',
            url: 'https://example.org/pond',
            x: 1050,
            y: 0,
            width: 200,
            height: 80
        },
        { id: 'void', type: 'text', text: '', x: 600, y: 0, width: 40, height: 40 },
        { id: 'alone', type: 'text', text: 'Heron post', x: 0, y: 600, width: 200, height: 80 }
    ],
    edges: [
        { id: 'a1', fromNode: 'over', toNode: 'hid1', label: 'seeps' },
        { id: 'a2', fromNode: 'under', toNode: 'over' },
        { id: 'a3', fromNode: 'top', toNode: 'zone', label: 'drains' },
        { id: 'a4', fromNode: 'hid2', toNode: 'link' },
        { id: 'a5', fromNode: 'link', toNode: 'bare' },
        { id: 'a6', fromNode: 'void', toNode: 'top', label: 'joins' },
        { id: 'a7', fromNode: 'hid1', toNode: 'hid2' },
        { id: 'a8', fromNode: 'top', toNode: 'void' }
    ]
}

const cardOf: CardOf = (node) =>
    node.type === 'text'
        ? { title: node.text, html: `<p>${node.text}</p>` }
        : { title: 'example.org', html: '<a href="https://example.org/pond">example.org</a>' }

function rendered(canvas: Canvas = CANVAS): { html: string; root: Element } {
    const html = renderCanvas(canvas, { title: 'Pond plan', cardOf })
    const root: Element = {
        type: 'element',
        tagName: 'div',
        properties: {},
        children: fromHtml(html, { fragment: true }).children as Element['children']
    }
    return { html, root }
}

/** The text of the line of a card (`rect`) is not its name: the name is its title from far. */
function nameOf(card: Element): string {
    return toText(selectAll('[data-cv-far] text', card)[0] ?? card).trim()
}

/** The box of the line of a card, as `x y width height`. */
function boxOf(card: Element): string {
    const line =
        selectAll(':scope > rect', card)[0] ??
        card.children.find(
            (child): child is Element => child.type === 'element' && child.tagName === 'rect'
        )
    const p = line?.properties ?? {}
    return [p['x'], p['y'], p['width'], p['height']].map(String).join(' ')
}

describe('the ends of an edge (data-cv-ends, attack 1 of the review of issue 176)', () => {
    test('with withheld cards between overlapping cards, each number is the card at that place in the page', () => {
        const { root } = rendered()
        const cards = selectAll('[data-cv-card]', root)
        const parts = selectAll('[data-cv-group],[data-cv-card],[data-cv-chip]', root)
        const byName = new Map(cards.map((card) => [nameOf(card), boxOf(card)]))
        const node = (id: string): string => {
            const one = CANVAS.nodes.find((each) => each.id === id)
            if (one === undefined) return '?'
            const box = one.type === 'withheld' ? chipBox(one) : one
            return [box.x, box.y, box.width, box.height].map(String).join(' ')
        }
        // The withheld cards and the groups are no card of the board.
        expect(cards).toHaveLength(6)
        const ends = selectAll('[data-cv-ends]', root).map((edge) =>
            String(edge.properties['dataCvEnds'])
                .split(' ')
                .map((at) => boxOf(parts[Number(at)] ?? root))
        )
        expect(ends).toEqual([
            [node('over'), node('hid1')],
            [node('under'), node('over')],
            [node('top'), node('zone')],
            [node('hid2'), node('link')],
            [node('link'), node('bare')],
            [node('void'), node('top')],
            [node('hid1'), node('hid2')],
            [node('top'), node('void')]
        ])
        expect(byName.get('Clay layer')).toBe(node('under'))
    })

    test('the numbers are places in the page only: no id of a node, nothing out of range', () => {
        const { root } = rendered()
        const count = selectAll('[data-cv-group],[data-cv-card],[data-cv-chip]', root).length
        for (const edge of selectAll('[data-cv-ends]', root)) {
            const value = String(edge.properties['dataCvEnds'])
            expect(value).toMatch(/^\d+ \d+$/u)
            for (const at of value.split(' ').map(Number)) {
                expect(at).toBeLessThan(count)
            }
        }
        // No id of any node is in an attribute of the board.
        const board = selectAll('[data-cv-board]', root)[0] ?? root
        const values = selectAll('*', board).flatMap((element) =>
            Object.values(element.properties).map(String)
        )
        for (const id of CANVAS.nodes.map((node) => node.id)) {
            expect(values.filter((value) => value === id || value.split(' ').includes(id))).toEqual(
                []
            )
        }
    })

    test('a withheld card gives no more than the page shows: the place of its chip', () => {
        const { html } = rendered()
        // "Not published": two chips, two items of the list, and the edges that lead to one
        // (a1, a7), as before the ticket; the board adds no text for them.
        const board = html.slice(html.indexOf('<figure'))
        expect(board.split(NOT_PUBLISHED)).toHaveLength(3)
        // The mark of a chip has no value (issue 306): its number is its place on the board.
        expect(board.match(/<g data-cv-chip>/gu)).toHaveLength(2)
    })
})

describe('the description of a card (aria-describedby, attack 1 of the review of issue 176)', () => {
    test('every id that a card names exists once in the page, and is the lines of its own item', () => {
        const { root } = rendered()
        const ids = selectAll('[id]', root).map((element) => String(element.properties['id']))
        expect(new Set(ids).size).toBe(ids.length)
        const described = selectAll('[aria-describedby]', root)
        expect(described.length).toBeGreaterThan(0)
        for (const card of described) {
            const refs = card.properties['ariaDescribedBy']
            const list = Array.isArray(refs) ? refs.map(String) : String(refs).split(' ')
            for (const id of list) expect(ids.filter((one) => one === id)).toHaveLength(1)
        }
    })

    test('a reader hears only names that the page shows, a withheld card as "Not published"', () => {
        const { root } = rendered()
        const shown = new Set([
            ...selectAll('[data-cv-card]', root).map(nameOf),
            NOT_PUBLISHED,
            EMPTY_CARD,
            'Wet zone'
        ])
        const heard = selectAll('[data-cv-card][aria-describedby]', root).map((card) => {
            const id = String(card.properties['ariaDescribedBy'])
            const lines = selectAll(`[id="${id}"] > p`, root).map((line) =>
                toText(line).replaceAll(/\s+/gu, ' ').trim()
            )
            return [nameOf(card), lines] as const
        })
        expect(heard.length).toBeGreaterThan(0)
        for (const [name, lines] of heard) {
            for (const line of lines) {
                const match = /^Leads to (.+?)(?: \((seeps|drains|joins)\))?$/u.exec(line)
                expect(match, `${name}: ${line}`).not.toBeNull()
                expect(shown.has(match?.[1] ?? ''), `${name}: ${line}`).toBe(true)
            }
        }
        const sand = heard.find(([name]) => name === 'Sand layer')
        expect(sand?.[1]).toEqual([`Leads to ${NOT_PUBLISHED} (seeps)`])
    })

    test('a card whose only edge leads to a group with no label (not in the list) has no description', () => {
        const { root } = rendered()
        const link = selectAll('[data-cv-card]', root).find(
            (card) => nameOf(card) === 'example.org'
        )
        expect(link?.properties['ariaDescribedBy']).toBeUndefined()
    })
})
