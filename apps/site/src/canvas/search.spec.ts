import { describe, expect, test } from 'bun:test'
import type { Element, ElementContent } from 'hast'
import { fromHtml } from 'hast-util-from-html'
import { selectAll } from 'hast-util-select'
import type { PublishedCanvas, PublishedNote } from '../content-store.ts'
import { markdownProcessor } from '../rendering/markup.ts'
import { canvasFormsOf } from './canvas-pages.ts'
import type { Canvas } from './cleaned.ts'
import { renderCanvas, type CardOf } from './render.ts'

// What the full-text index reads of the page of a canvas (issue 173, D18):
// the list form only, so that no text counts two times; at the seams of the
// page (`renderCanvas()`) and of the build (`canvasFormsOf()`). The build
// test of the search (`canvas-site.spec.ts`) runs Pagefind on the built
// page. Invented names only.

/**
 * The text that the full-text index reads of a page: the text of each
 * element marked `data-pagefind-body`, without the elements marked
 * `data-pagefind-ignore`, as Pagefind reads it.
 */
function searchText(html: string): string[] {
    const texts: string[] = []
    const walk = (node: ElementContent, inBody: boolean): void => {
        if (node.type === 'text') {
            if (inBody && node.value.trim() !== '') texts.push(node.value.trim())
            return
        }
        if (node.type !== 'element') return
        if (node.properties['dataPagefindIgnore'] !== undefined) return
        const body = inBody || node.properties['dataPagefindBody'] !== undefined
        for (const child of node.children) walk(child, body)
    }
    for (const child of fromHtml(html, { fragment: true }).children) {
        if (child.type === 'element' || child.type === 'text') walk(child, false)
    }
    return texts
}

function root(html: string): Element {
    return {
        type: 'element',
        tagName: 'div',
        properties: {},
        children: fromHtml(html, { fragment: true }).children as ElementContent[]
    }
}

const CANVAS: Canvas = {
    nodes: [
        { id: 'g', type: 'group', label: 'North <bed>', x: -20, y: -20, width: 700, height: 300 },
        { id: 't', type: 'text', text: 'Sow beans', x: 0, y: 0, width: 200, height: 60 },
        { id: 'w', type: 'withheld', x: 400, y: 0, width: 200, height: 200, color: '1' },
        { id: 'e', type: 'text', text: '  ', x: 0, y: 600, width: 50, height: 50 },
        { id: 'l', type: 'link', url: 'https://example.org/', x: 0, y: 400, width: 200, height: 60 }
    ],
    edges: [
        { id: 'e1', fromNode: 't', toNode: 'w', label: 'costs' },
        { id: 'e2', fromNode: 'l', toNode: 'e' }
    ]
}

const cardOf: CardOf = (node) =>
    node.type === 'text'
        ? { title: node.text, html: `<p>${node.text}</p>` }
        : { title: 'example.org', html: '<a href="https://example.org/">example.org</a>' }

describe('the page of a canvas', () => {
    test('the list is the one search body; the board and the words of the page are not read', () => {
        const html = renderCanvas(CANVAS, { title: 'Garden plan', cardOf })

        expect(selectAll('[data-pagefind-body]', root(html)).map((node) => node.tagName)).toEqual([
            'ol'
        ])
        expect(selectAll('[data-cv-list][data-pagefind-body]', root(html))).toHaveLength(1)
        expect(selectAll('[data-cv-board][data-pagefind-ignore]', root(html))).toHaveLength(1)
        // The text of each card one time, and the label of a group and of an
        // edge; not "Not published", "An empty card", "Leads to" or the name
        // of the card that an edge leads to, which the list says already.
        expect(searchText(html)).toEqual(['North <bed>', 'Sow beans', '(costs)', 'example.org'])
    })
})

const renderer = await markdownProcessor().createRenderer({ syntaxHighlight: false })
const markup = async (text: string): Promise<string> => (await renderer.render(text)).code
const TIME = '2031-01-01T00:00:00Z'
const COMPOST_SOURCE = '# Compost\n\nTurn the heap weekly.\n\n## Layers\n\nGreen then brown.\n'
const NODE = { x: 0, y: 0, width: 200, height: 100 }

/** The HTML of the page of a canvas `Beds.canvas` with these nodes, beside the published note `Garden/Compost.md`. */
async function pageOf(nodes: object[]): Promise<string> {
    const compost: PublishedNote = {
        id: 'cccccccccccccccc',
        vaultPath: 'Garden/Compost.md',
        path: '/Garden/Compost',
        file: '-/note/cccccccccccccccc.html',
        markdownFile: '-/md/cccccccccccccccc.md',
        aliases: [],
        formerPaths: [],
        title: 'Compost',
        firstPublished: TIME,
        lastPublished: TIME,
        links: [],
        attachments: []
    }
    const beds: PublishedCanvas = {
        id: 'dddddddddddddddd',
        vaultPath: 'Beds.canvas',
        resolverPath: 'Beds.canvas.md',
        path: '/Beds.canvas',
        file: '-/canvas/dddddddddddddddd.html',
        markdownFile: '-/md/dddddddddddddddd.md',
        formerPaths: [],
        title: 'Beds',
        firstPublished: TIME,
        lastPublished: TIME,
        links: [{ link: 'Garden/Compost', path: 'Garden/Compost.md' }],
        attachments: []
    }
    const forms = await canvasFormsOf({
        canvases: [beds],
        notes: [compost],
        siteNotes: [
            {
                vaultPath: compost.vaultPath,
                path: compost.path,
                markup: await markup(COMPOST_SOURCE),
                links: new Map(),
                files: new Map()
            }
        ],
        readStored: () => Promise.resolve(JSON.stringify({ edges: [], nodes })),
        readNote: () => Promise.resolve(COMPOST_SOURCE),
        markup
    })
    return forms.get(beds.vaultPath)?.html ?? ''
}

describe('the cards of a published note on the page of a canvas', () => {
    test('a card of a note gives its name to the search, not its text: the page of the note has it', async () => {
        const html = await pageOf([
            { ...NODE, id: 'c', type: 'file', file: 'Garden/Compost.md' },
            {
                ...NODE,
                id: 'h',
                type: 'file',
                file: 'Garden/Compost.md',
                subpath: '#Layers',
                y: 200
            }
        ])

        expect(html).toContain('Turn the heap weekly.')
        expect(html).toContain('Green then brown.')
        expect(searchText(html)).toEqual(['Compost', 'Compost > Layers'])
    })

    test('an embed of a note in a text card is not read; the text around it is', async () => {
        const html = await pageOf([
            { ...NODE, id: 't', type: 'text', text: 'Before the beds\n\n![[Garden/Compost]]' }
        ])

        expect(html).toContain('Turn the heap weekly.')
        expect(searchText(html)).toEqual(['Before the beds'])
    })
})
