import { describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import type { Element, Root } from 'hast'
import { fromHtml } from 'hast-util-from-html'
import { selectAll } from 'hast-util-select'
import type { PublishedCanvas } from '../content-store.ts'
import { markdownProcessor } from '../rendering/markup.ts'
import { startBoard } from './board.ts'
import { canvasFormsOf } from './canvas-pages.ts'

// The attack review of issue 177 (an address that names one card): what the
// address makes visible, at the seam of the build (`canvasFormsOf()`, from a
// stored cleaned canvas through its strict reader) and of the module of the
// board (`startBoard()`). Invented names only.

const TIME = '2031-01-01T00:00:00Z'
const BOX = { width: 200, height: 100 }

function canvasNamed(vaultPath: string): PublishedCanvas {
    return {
        id: 'eeeeeeeeeeeeeeee',
        vaultPath,
        resolverPath: `${vaultPath}.md`,
        path: `/${vaultPath}`,
        file: '-/canvas/eeeeeeeeeeeeeeee.html',
        markdownFile: '-/md/eeeeeeeeeeeeeeee.md',
        formerPaths: [],
        title: vaultPath.replace(/\.canvas$/u, ''),
        firstPublished: TIME,
        lastPublished: TIME,
        links: [],
        attachments: []
    }
}

interface Forms {
    readonly html: string
    readonly embed: string
    readonly markdown: string
}

async function formsOf(stored: unknown): Promise<Forms> {
    const renderer = await markdownProcessor().createRenderer({ syntaxHighlight: false })
    const forms = await canvasFormsOf({
        canvases: [canvasNamed('Pond.canvas')],
        notes: [],
        siteNotes: [],
        options: {},
        readStored: () => Promise.resolve(JSON.stringify(stored)),
        readNote: () => Promise.resolve(''),
        markup: async (text) => (await renderer.render(text)).code
    })
    const form = forms.get('Pond.canvas')
    if (form === undefined) throw new Error('no page')
    return { html: form.html, embed: form.embed, markdown: form.markdown }
}

function idsOf(html: string): string[] {
    const root: Root = fromHtml(html, { fragment: true })
    return selectAll('[id]', root).map((element: Element) => String(element.properties['id']))
}

function repeated(values: readonly string[]): string[] {
    return values.filter((value, index) => values.indexOf(value) !== index)
}

describe('two nodes with one id in the cleaned canvas (attack 1)', () => {
    // The strict reader of the cleaned canvas accepts two nodes with one id; the list numbers
    // each item by its own place, so the page has no two elements with one id. An older fault
    // (the list of issue 165), not of issue 177: the twins have no address of a card.
    test('every element of the page has an id of its own', async () => {
        const { html } = await formsOf({
            nodes: [
                { id: 'twin', type: 'text', text: 'Reed bed', x: 0, y: 0, ...BOX },
                { id: 'twin', type: 'text', text: 'Clay layer', x: 0, y: 300, ...BOX },
                { id: 'gate', type: 'text', text: 'Gate', x: 400, y: 0, ...BOX }
            ],
            edges: [{ id: 'e', fromNode: 'gate', toNode: 'twin' }]
        })

        expect(repeated(idsOf(html))).toEqual([])
    })
})

describe('what the address of a card makes visible (attack 1)', () => {
    const STORED = {
        nodes: [
            {
                id: 'grp4hidden',
                type: 'group',
                label: 'North',
                x: -20,
                y: -20,
                width: 900,
                height: 600
            },
            { id: 'shown1', type: 'text', text: 'Reed bed', x: 0, y: 0, ...BOX },
            { id: 'wh5hidden', type: 'withheld', x: 300, y: 0, ...BOX },
            // A card of a note that this build does not publish: the build withholds it (D5).
            { id: 'fl6hidden', type: 'file', file: 'Shed/Hidden plan.md', x: 0, y: 300, ...BOX },
            // A text card whose one line is an embed that cannot show is withheld too.
            { id: 'em7hidden', type: 'text', text: '![[Hidden plan]]', x: 300, y: 300, ...BOX },
            // A text card with no text that no edge names is not listed.
            { id: 'bl8hidden', type: 'text', text: ' ', x: 600, y: 300, ...BOX }
        ],
        edges: [
            { id: 'ed9hidden', fromNode: 'shown1', toNode: 'wh5hidden' },
            { id: 'edAhidden', fromNode: 'fl6hidden', toNode: 'em7hidden' }
        ]
    }

    test('no id of a group, a withheld card, a card that the build withholds, an unlisted card or an edge is in the page, the embed or the Markdown form', async () => {
        const { html, embed, markdown } = await formsOf(STORED)

        expect(html).toContain('id="card-shown1"')
        for (const form of [html, embed, markdown]) {
            expect(form).not.toMatch(/[\w]+hidden/u)
        }
    })

    test('ids that differ by letter case are two addresses, and the module of the board tells them apart', async () => {
        const { html } = await formsOf({
            nodes: [
                { id: 'Fern', type: 'text', text: 'Big fern', x: 0, y: 0, ...BOX },
                { id: 'fern', type: 'text', text: 'Small fern', x: 400, y: 0, ...BOX },
                // A card with no address: a card with no connection dims nothing (issue 306).
                { id: 'the moss', type: 'text', text: 'Moss', x: 800, y: 0, ...BOX }
            ],
            edges: [{ id: 'e', fromNode: 'fern', toNode: 'the moss' }]
        })
        expect(idsOf(html).filter((id) => id.startsWith('card-'))).toEqual([
            'card-Fern',
            'card-fern'
        ])

        const window = new Window({ url: 'https://notes.example/Pond.canvas#card-fern' })
        try {
            const document = window.document as unknown as Document
            document.body.innerHTML = `<main>${html}</main>`
            const figure = document.querySelector<HTMLElement>('[data-cv-board]')
            const picture = document.querySelector('[data-cv-picture]')
            if (figure === null || picture === null) throw new Error('no board')
            Object.defineProperty(picture, 'getBoundingClientRect', {
                value: () => ({ left: 0, top: 0, x: 0, y: 0, width: 800, height: 300 })
            })
            expect(startBoard(figure)).toBeDefined()
            const dimmed = [...picture.querySelectorAll('[data-cv-card]')]
                .filter(
                    (card) =>
                        card.querySelector(':scope > rect')?.getAttribute('stroke-opacity') === '.2'
                )
                .map((card) => card.getAttribute('data-cv-card'))
            expect(dimmed).toEqual(['card-Fern'])
            expect(window.location.hash).toBe('#card-fern')
        } finally {
            await window.happyDOM.close()
        }
    })

    test('ids that are words of the page, of 64 and of 65 characters: one element for each id, and no address points at another element', async () => {
        const words = [
            'cv-board',
            'cv-list',
            'main',
            'canvas-card-1',
            'canvas-leads-1',
            'card-shown',
            '__proto__',
            'constructor',
            'x'.repeat(64),
            'y'.repeat(65)
        ]
        const { html } = await formsOf({
            nodes: words.map((id, index) => ({
                id,
                type: 'text',
                text: `Stone ${String(index)}`,
                x: 0,
                y: index * 200,
                ...BOX
            })),
            edges: [{ id: 'e', fromNode: 'cv-board', toNode: 'cv-list' }]
        })
        const ids = idsOf(html)

        expect(repeated(ids)).toEqual([])
        expect(ids.filter((id) => id.startsWith('card-')).toSorted()).toEqual(
            words
                .filter((id) => id.length <= 64)
                .map((id) => `card-${id}`)
                .toSorted()
        )
        // Each place is the first child of an item of the list.
        const root: Root = fromHtml(html, { fragment: true })
        expect(selectAll('[data-cv-list] > li > span[id^="card-"]:first-child', root)).toHaveLength(
            words.length - 1
        )
    })
})
