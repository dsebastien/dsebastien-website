import { describe, expect, test } from 'bun:test'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Element, Root } from 'hast'
import { fromHtml } from 'hast-util-from-html'
import { selectAll } from 'hast-util-select'
import * as pagefind from 'pagefind'
import type { PublishedCanvas } from '../content-store.ts'
import { markdownProcessor } from '../rendering/markup.ts'
import { canvasFormsOf } from './canvas-pages.ts'
import type { Canvas } from './cleaned.ts'
import { renderCanvas, type CardOf } from './render.ts'

// Issue 177 (D30 (b), point 14 of "The build" of the canonical form): the
// address of a card is the address of the page with the fragment
// `#card-<id>`, the id of the node in the canvas file. The fragment is the id
// of the item of the card in the list, so with no script the browser goes
// there; the card on the board names the same address (`data-cv-card`), so
// the module of the board flies to it. A withheld card, a group, and a card
// whose id has another form or is repeated have no address. Invented names
// only.

const cardOf: CardOf = (node) =>
    node.type === 'text'
        ? { title: node.text, html: `<p>${node.text}</p>` }
        : { title: 'example.org', html: '<a href="https://example.org/">example.org</a>' }

const BOX = { width: 200, height: 60 }

/** The page of a canvas as a tree. */
function pageOf(canvas: Canvas): Element {
    const root = fromHtml(renderCanvas(canvas, { title: 'Beds', cardOf }), { fragment: true })
    return { type: 'element', tagName: 'div', properties: {}, children: root.children as never }
}

const idsOf = (root: Element, selector: string): unknown[] =>
    selectAll(selector, root).map((element) => element.properties['id'])

const marksOf = (root: Element): unknown[] =>
    selectAll('[data-cv-card]', root).map((card) => card.properties['dataCvCard'])

const CANVAS: Canvas = {
    nodes: [
        { id: 'g1', type: 'group', label: 'North', x: -20, y: -20, width: 900, height: 400 },
        { id: '6f1a09c2d4b3e875', type: 'text', text: 'Sow beans', x: 0, y: 0, ...BOX },
        { id: 'zz9hiddenplan', type: 'withheld', x: 300, y: 0, ...BOX },
        { id: 'link_1', type: 'link', url: 'https://example.org/', x: 600, y: 0, ...BOX }
    ],
    edges: [
        { id: 'e1', fromNode: '6f1a09c2d4b3e875', toNode: 'link_1' },
        { id: 'e2', fromNode: 'link_1', toNode: 'zz9hiddenplan' }
    ]
}

describe('the address of a card (issue 177)', () => {
    test('a shown card: an empty element at the start of its item of the list has the id of its address, and its card on the board names it', () => {
        const root = pageOf(CANVAS)

        // Every item keeps its number, as before (the links "Leads to" lead there).
        expect(idsOf(root, '[data-cv-list] > li')).toEqual([
            'canvas-card-1',
            'canvas-card-2',
            'canvas-card-3',
            'canvas-card-4'
        ])
        const places = selectAll('[data-cv-list] > li > span[id]:first-child', root)
        expect(places.map((place) => place.properties['id'])).toEqual([
            'card-6f1a09c2d4b3e875',
            'card-link_1'
        ])
        // Empty, and outside the search index (Pagefind keeps the id of an element that it reads).
        for (const place of places) {
            expect(place.children).toEqual([])
            expect(place.properties['dataPagefindIgnore']).toBe('')
        }
        // The cards of the board in the drawing order; the chip of the withheld card is no card.
        expect(marksOf(root)).toEqual(['card-6f1a09c2d4b3e875', 'card-link_1'])
    })

    test('the links "Leads to" do not change: they lead to the number of the item', () => {
        const html = renderCanvas(CANVAS, { title: 'Beds', cardOf })

        expect(html).toContain('Leads to <a href="#canvas-card-4">example.org</a>')
        expect(html).toContain('Leads to <a href="#canvas-card-3">Not published</a>')
    })

    test('a withheld card has no address: its item has the form of every item, and its id in the canvas is nowhere on the page', () => {
        const html = renderCanvas(CANVAS, { title: 'Beds', cardOf })
        const withheld = selectAll('[data-cv-list] > li', pageOf(CANVAS))[2]

        expect(html).not.toContain('zz9hiddenplan')
        expect(withheld?.properties['id']).toBe('canvas-card-3')
        expect(selectAll('[id]', { type: 'root', children: withheld?.children ?? [] })).toEqual([])
        expect(selectAll('[data-canvas-chip]', pageOf(CANVAS))[0]?.properties['id']).toBe(undefined)
    })

    test('a group has no address, and the ids of the canvas are on the page for the cards with an address only', () => {
        const html = renderCanvas(CANVAS, { title: 'Beds', cardOf })

        expect(html).not.toContain('g1')
        expect(html).not.toContain('"e1"')
    })

    test('an id of another form, or an id that two nodes have, gives no address', () => {
        const odd = [
            'two words',
            'quote"d',
            '<img src=x onerror=alert(1)>',
            'é1',
            'a.b',
            'a/b',
            '',
            'x'.repeat(65),
            'card-1',
            'dup',
            'dup'
        ]
        const canvas: Canvas = {
            nodes: [
                ...odd.map((id, index) => ({
                    id,
                    type: 'text' as const,
                    text: `Card ${String(index)}`,
                    x: 0,
                    y: index * 100,
                    ...BOX
                })),
                // A group with the id of a card takes the address of that card away too.
                { id: 'shared', type: 'group', label: 'South', x: 500, y: 0, ...BOX },
                { id: 'shared', type: 'text', text: 'Shared', x: 500, y: 200, ...BOX },
                { id: 'x'.repeat(64), type: 'text', text: 'Long id', x: 500, y: 400, ...BOX }
            ],
            edges: []
        }
        const root = pageOf(canvas)
        const marks = marksOf(root)

        // `card-1` is a well-formed id of its own: its address is `card-card-1`.
        expect(marks.filter((mark) => mark !== '').toSorted()).toEqual([
            'card-card-1',
            `card-${'x'.repeat(64)}`
        ])
        // The places of the addresses: one for each mark, and no address two times.
        const places = idsOf(root, '[data-cv-list] span[id]').map(String)
        expect(places.toSorted()).toEqual(
            marks
                .filter((mark) => mark !== '')
                .map(String)
                .toSorted()
        )
        expect(renderCanvas(canvas, { title: 'Beds', cardOf })).not.toContain('onerror=alert')
    })

    test('two nodes with one id: each item has its own number, and "Leads to" reaches the node that the board draws, the last one', () => {
        const canvas: Canvas = {
            nodes: [
                { id: 'twin', type: 'text', text: 'Reed bed', x: 0, y: 0, ...BOX },
                { id: 'twin', type: 'text', text: 'Clay layer', x: 0, y: 300, ...BOX },
                { id: 'gate', type: 'text', text: 'Gate', x: 400, y: 0, ...BOX }
            ],
            edges: [{ id: 'e', fromNode: 'gate', toNode: 'twin' }]
        }
        const root = pageOf(canvas)
        const items = selectAll('[data-cv-list] > li', root)

        expect(items.map((item) => item.properties['id'])).toEqual([
            'canvas-card-1',
            'canvas-card-2',
            'canvas-card-3'
        ])
        const link = selectAll('a[href^="#canvas-card-"]', root)[0]
        expect(link?.properties['href']).toBe('#canvas-card-3')
        const target = items.find((item) => item.properties['id'] === 'canvas-card-3')
        expect(JSON.stringify(target)).toContain('Clay layer')
    })

    test('a text card with no text that no edge names is not in the list, and has no address', () => {
        const canvas: Canvas = {
            nodes: [{ id: 'blank1', type: 'text', text: ' ', x: 0, y: 0, ...BOX }],
            edges: []
        }

        expect(marksOf(pageOf(canvas))).toEqual([''])
    })
})

const TIME = '2031-01-01T00:00:00Z'

function canvasNamed(vaultPath: string, id: string): PublishedCanvas {
    const name = vaultPath.replace(/\.canvas$/u, '')
    return {
        id,
        vaultPath,
        resolverPath: `${vaultPath}.md`,
        path: `/${vaultPath}`,
        file: `-/canvas/${id}.html`,
        markdownFile: `-/md/${id}.md`,
        formerPaths: [],
        title: name,
        firstPublished: TIME,
        lastPublished: TIME,
        links: [],
        attachments: []
    }
}

const STORED = {
    nodes: [
        { id: 'a1', type: 'text', text: 'Reed bed', x: 0, y: 0, width: 200, height: 100 },
        { id: 'b2', type: 'text', text: 'Clay layer', x: 300, y: 0, width: 200, height: 100 }
    ],
    edges: [{ id: 'e', fromNode: 'a1', toNode: 'b2' }]
}

async function formsOf(): ReturnType<typeof canvasFormsOf> {
    const renderer = await markdownProcessor().createRenderer({ syntaxHighlight: false })
    return canvasFormsOf({
        canvases: [canvasNamed('Beds.canvas', 'dddddddddddddddd')],
        notes: [],
        siteNotes: [],
        options: {},
        readStored: () => Promise.resolve(JSON.stringify(STORED)),
        readNote: () => Promise.resolve(''),
        markup: async (text) => (await renderer.render(text)).code
    })
}

describe('what carries the address of a card (issue 177)', () => {
    test('the board of an embed in a note names no address: it has no list', async () => {
        const forms = await formsOf()
        const page = forms.get('Beds.canvas')?.html ?? ''
        const embed = forms.get('Beds.canvas')?.embed ?? ''
        const root: Root = fromHtml(embed, { fragment: true })

        expect(page).toContain('data-cv-card="card-a1"')
        expect(embed).not.toContain('card-a1')
        expect(embed).not.toContain('card-b2')
        expect(
            selectAll('[data-cv-card]', root).map((card) => card.properties['dataCvCard'])
        ).toEqual(['', ''])
    })

    test('the Markdown form of a canvas names no address of a card', async () => {
        const forms = await formsOf()

        expect(forms.get('Beds.canvas')?.markdown ?? '').not.toMatch(/#card-|card-a1/u)
    })

    test('the Pagefind record of the page names no address of a card', async () => {
        const forms = await formsOf()
        const html = `<!doctype html><html lang="en"><head><title>Beds</title></head><body><main>
<h1 data-pagefind-body data-pagefind-meta="title:Beds">Beds</h1>
<div data-canvas data-pagefind-meta="type:Canvas">${forms.get('Beds.canvas')?.html ?? ''}</div>
</main></body></html>`
        const output = await mkdtemp(join(tmpdir(), 'canvas-address-'))
        try {
            const { index } = await pagefind.createIndex({})
            await index?.addHTMLFile({ url: '/Beds.canvas', content: html })
            await index?.writeFiles({ outputPath: output })
            await pagefind.close()
            const names = (await readdir(join(output, 'fragment'))).filter((name) =>
                name.endsWith('.pf_fragment')
            )
            expect(names).toHaveLength(1)
            const bytes = new Uint8Array(await readFile(join(output, 'fragment', names[0] ?? '')))
            const start = bytes.findIndex((byte, at) => byte === 0x1f && bytes[at + 1] === 0x8b)
            const record = new TextDecoder().decode(Bun.gunzipSync(bytes.slice(start)))
            expect(record).toContain('Reed bed')
            expect(record).not.toContain('card-a1')
            expect(record).not.toContain('card-b2')
        } finally {
            await rm(output, { recursive: true, force: true })
        }
    })
})
