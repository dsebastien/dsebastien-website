import { describe, expect, test } from 'bun:test'
import type { Element } from 'hast'
import { fromHtml } from 'hast-util-from-html'
import { selectAll } from 'hast-util-select'
import { toText } from 'hast-util-to-text'
import type { PublishedCanvas, PublishedNote } from '../content-store.ts'
import { markdownProcessor } from '../rendering/markup.ts'
import { canvasFormsOf } from './canvas-pages.ts'
import type { Canvas } from './cleaned.ts'
import { frameOf, GROUP_NAME, groupNameSize, TITLE_LINES, titleLines } from './layout.ts'
import { NOT_PUBLISHED, renderCanvas } from './render.ts'
import { fitOf, flownTo, limitsOf, NEAR } from './view.ts'

// Titles from far, text from near, a flight to a card (issue 168, D22), at
// the seams of the build: the layout of a title, the view of a flight, the
// static board of `renderCanvas()`, and the cards of `canvasFormsOf()` with
// the Markdown processor of the site. Invented names only.

describe('the title of a card in the far view (titleLines)', () => {
    test('a short title fills its box on one line, with a margin', () => {
        const title = titleLines('Compost', { x: 0, y: 0, width: 400, height: 400 })

        expect(title?.lines).toEqual(['Compost'])
        // 400 less a margin of 8 percent on each side, for the widths of the
        // table: C 0.8, m 1, t 0.45, and four other small letters of 0.65.
        expect(title?.size).toBe(Math.floor(336 / (0.8 + 1 + 0.45 + 4 * 0.65)))
    })

    test('the width guess is safe for wide letters, capitals and emoji', () => {
        const box = { x: 0, y: 0, width: 1000, height: 200 }
        // Six W and six M: 12 sizes and a space (0.3), on one line in a flat box.
        expect(titleLines('WWWWWW MMMMMM', box)?.size).toBe(Math.floor(968 / 12.3))
        // A capital is 0.8, an emoji 1.4, a mark that joins 0.
        expect(titleLines('ABC', box)?.size).toBe(Math.floor(Math.min(968 / 2.4, 168 / 1.2)))
        const leaf = titleLines('🌿🌿🌿', { x: 0, y: 0, width: 1000, height: 1000 })
        expect(leaf?.size).toBe(Math.floor(840 / 4.2))
        const joined = titleLines('été', { x: 0, y: 0, width: 1000, height: 1000 })
        expect(joined?.size).toBe(Math.floor(840 / (2 * 0.65 + 0.45)))
    })

    test('a line followed by another counts the space between them', () => {
        // Two words of 5 W in a square: 2 lines, the first 5 W and a space.
        const title = titleLines('WWWWW WWWWW', { x: 0, y: 0, width: 1000, height: 1000 })
        expect(title?.lines).toEqual(['WWWWW', 'WWWWW'])
        expect(title?.size).toBe(Math.floor(840 / 5.3))
    })

    test('a first word wider than the limit is cut by characters, never inside a character', () => {
        const box = { x: 0, y: 0, width: 1600, height: 900 }
        const family = '👨‍👩‍👧'
        for (const word of ['x'.repeat(300), '漢'.repeat(120), family.repeat(40), 'é'.repeat(90)]) {
            const shown = titleLines(word, box)?.lines.join('') ?? ''
            expect(shown.endsWith('…')).toBe(true)
            const kept = shown.slice(0, -1)
            expect(word.startsWith(kept)).toBe(true)
            const graphemes = [
                ...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(word)
            ]
            const cuts = new Set(graphemes.map(({ index }) => index))
            expect(cuts.has(kept.length)).toBe(true)
        }
        // The family emoji is cut between two families only.
        const families = titleLines(family.repeat(40), box)?.lines.join('') ?? ''
        expect(families.slice(0, -1).length % family.length).toBe(0)
    })

    test('a longer title takes up to three lines when its type is then larger', () => {
        const title = titleLines('Where the beans grow in the north bed', {
            x: 0,
            y: 0,
            width: 400,
            height: 400
        })

        expect(title?.lines.length).toBeGreaterThan(1)
        expect(title?.lines.length).toBeLessThanOrEqual(TITLE_LINES)
        expect(title?.lines.join(' ')).toBe('Where the beans grow in the north bed')
        const one = titleLines('Where the beans grow in the north bed', {
            x: 0,
            y: 0,
            width: 2400,
            height: 60
        })
        expect(one?.lines).toHaveLength(1)
    })

    test('a title wider than sixty characters keeps its first words and ends with an ellipsis', () => {
        const long = Array.from({ length: 30 }, (_, index) => `word${String(index)}`).join(' ')
        const title = titleLines(long, { x: 0, y: 0, width: 600, height: 300 })
        const shown = title?.lines.join(' ') ?? ''

        expect(shown.endsWith('…')).toBe(true)
        expect(shown.length).toBeLessThanOrEqual(61)
        expect(long.startsWith(shown.slice(0, -1))).toBe(true)
    })

    test('a text with no word has no title', () => {
        expect(titleLines('  ', { x: 0, y: 0, width: 400, height: 400 })).toBeUndefined()
    })

    test('the name of a group grows with the group, up to a thirtieth of the canvas', () => {
        const canvas = { x: 0, y: 0, width: 12_000, height: 8000 }

        expect(groupNameSize('North', { x: 0, y: 0, width: 300, height: 60 }, canvas)).toBe(
            GROUP_NAME
        )
        expect(groupNameSize('North', { x: 0, y: 0, width: 4000, height: 3000 }, canvas)).toBe(400)
    })
})

describe('a flight to a card (flownTo)', () => {
    const frame = { x: 0, y: 0, width: 12_000, height: 6000 }
    const box = { width: 1200, height: 600 }

    test('a card fits the box, in its middle, with a margin', () => {
        const card = { x: 6000, y: 3000, width: 1000, height: 400 }
        const view = flownTo(card, frame, box)

        expect(view.scale).toBeCloseTo(0.9 * 1.2)
        expect(view.panX + (card.x + card.width / 2) * view.scale).toBeCloseTo(box.width / 2)
        expect(view.panY + (card.y + card.height / 2) * view.scale).toBeCloseTo(box.height / 2)
    })

    test('a small card stops at the largest view', () => {
        const view = flownTo({ x: 10, y: 10, width: 20, height: 20 }, frame, box)

        expect(view.scale).toBe(limitsOf(frame, box).maximum)
    })

    test('a card too large for the box is shown near, from its top and its left side', () => {
        const card = { x: 100, y: 200, width: 4000, height: 3000 }
        const view = flownTo(card, frame, box)

        expect(view.scale).toBe(NEAR)
        expect(view.panX + card.x * view.scale).toBeCloseTo(box.width * 0.05)
        expect(view.panY + card.y * view.scale).toBeCloseTo(box.height * 0.05)
    })

    test('the whole canvas is far: the far view is the first view of a large canvas', () => {
        expect(fitOf(frame, box).scale).toBeLessThan(NEAR)
    })
})

/** A canvas of 12,000 units, as large as the large canvases of D22. */
const GROUP = { x: 0, y: 0, width: 5800, height: 3800 }

const LARGE: Canvas = {
    nodes: [
        { id: 'g', type: 'group', label: 'North beds', ...GROUP },
        { id: 't', type: 'text', text: 'Beans', x: 200, y: 200, width: 1600, height: 900 },
        { id: 'w', type: 'withheld', x: 2200, y: 200, width: 1600, height: 900, color: '2' },
        { id: 'e', type: 'text', text: ' ', x: 4200, y: 200, width: 1200, height: 900 },
        {
            id: 'l',
            type: 'link',
            url: 'https://example.org/beans',
            x: 6200,
            y: 4200,
            width: 5800,
            height: 3800
        }
    ],
    edges: []
}

function page(canvas: Canvas): Element {
    const html = renderCanvas(canvas, {
        title: 'Bean plan',
        cardOf: (node) =>
            node.type === 'text'
                ? { title: node.text, html: `<p>${node.text} <a href="/x">more</a></p>` }
                : { title: 'example.org', html: '<p><a href="/y">example.org</a></p>' }
    })
    return {
        type: 'element',
        tagName: 'div',
        properties: {},
        children: fromHtml(html, { fragment: true }).children as Element['children']
    }
}

describe('the static board is the far view (D22)', () => {
    test('with no script, a card shows its title in large type, and its text is hidden', () => {
        const board = page(LARGE)
        const texts = selectAll('[data-cv-card] foreignObject', board)

        expect(texts.length).toBe(3)
        for (const text of texts) {
            expect(text.properties['display']).toBe('none')
            expect(text.properties['dataCvNear']).toBe('')
        }
        const titles = selectAll('[data-cv-card] [data-cv-far] text', board).map((title) =>
            toText(title)
        )
        expect(titles).toEqual(['Beans', 'example.org'])
        const sizes = selectAll('[data-cv-card] [data-cv-far] text', board).map((title) =>
            Number(title.properties['fontSize'])
        )
        for (const size of sizes) expect(size).toBeGreaterThanOrEqual(200)
    })

    test('the list holds every text, with no script', () => {
        const list = selectAll('[data-cv-list]', page(LARGE))[0]
        if (list === undefined) throw new Error('no list')

        expect(toText(list)).toContain('Beans more')
        expect(selectAll('[data-cv-list] [display]', page(LARGE))).toHaveLength(0)
    })

    test('a group shows its name in large type from far, and its label near', () => {
        const names = selectAll('[data-cv-picture] > text', page(LARGE)).filter(
            (text) => toText(text) === 'North beds'
        )

        expect(names.map((name) => name.properties['fontSize'])).toEqual([
            String(GROUP_NAME),
            String(groupNameSize('North beds', GROUP, frameOf(LARGE.nodes)))
        ])
        expect(names[0]?.properties['display']).toBe('none')
        expect(names[1]?.properties['display']).toBeUndefined()
        // The frame holds the large name of a group at the top.
        const [svg] = selectAll('[data-cv-picture]', page(LARGE))
        const [, top] = String(svg?.properties['viewBox']).split(' ').map(Number)
        expect(top).toBeLessThanOrEqual(0 - Number(names[1]?.properties['fontSize']))
    })

    test('a withheld card shows "Not published" and nothing else; a card with no text has no title', () => {
        const board = page(LARGE)

        expect(selectAll('[data-canvas-chip]', board)).toHaveLength(1)
        // The chip is no card: no title, no stop of the keys.
        const cards = selectAll('[data-cv-card]', board)
        expect(cards).toHaveLength(3)
        for (const card of cards) expect(toText(card)).not.toContain(NOT_PUBLISHED)
    })

    test('the lines of a title are apart in its text: a screen reader hears the spaces', () => {
        const html = renderCanvas(
            {
                nodes: [{ id: 'a', type: 'text', text: 'x', x: 0, y: 0, width: 500, height: 360 }],
                edges: []
            },
            { title: 'Plots', cardOf: () => ({ title: 'Sorrel plot 0', html: '<p>x</p>' }) }
        )
        const [title] = selectAll('[data-cv-far] text', fromHtml(html, { fragment: true }))
        if (title === undefined) throw new Error('no title')

        expect(selectAll('tspan', title).length).toBeGreaterThan(1)
        // The text that the tree of a browser reads: every text node, in order.
        const raw = (node: Element): string =>
            node.children
                .map((child) =>
                    child.type === 'text' ? child.value : child.type === 'element' ? raw(child) : ''
                )
                .join('')
        expect(raw(title)).toBe('Sorrel plot 0')
    })

    test('the HTML of a card on the board keeps no mark of the board', () => {
        const html = renderCanvas(
            {
                nodes: [{ id: 'a', type: 'text', text: 'x', x: 0, y: 0, width: 500, height: 360 }],
                edges: []
            },
            {
                title: 'Marks',
                cardOf: () => ({
                    title: 'Marks',
                    html: '<p data-cv-card data-cv-near data-cv-far data-cv-fit data-cv-controls data-cv-board data-keep="1">x</p>'
                })
            }
        )
        const [card] = selectAll(
            '[data-cv-card] foreignObject p',
            fromHtml(html, { fragment: true })
        )

        expect(Object.keys(card?.properties ?? {})).toEqual(['dataKeep'])
    })

    test('a link before the board leads past it, to its bar', () => {
        const board = page(LARGE)
        const [view] = selectAll('.cv-view', board)
        const children = (view?.children ?? []).filter((child) => child.type === 'element')
        const at = children.findIndex((child) => child.properties['dataCvBoard'] !== undefined)
        const first = children[at - 1]
        if (first === undefined) throw new Error('no link')

        expect(first.tagName).toBe('a')
        expect(first.properties['className']).toEqual(['cv-board', 'skip-link'])
        expect(toText(first)).toBe('Skip the board')
        expect(first.properties['href']).toBe('#cv-bar')
        expect(selectAll('#cv-bar[data-cv-controls]', board)).toHaveLength(1)
    })
})

// The cards of a build: a title is the name that the page already shows for
// a card (issue 175), never what a card drops or what the build withholds.

const renderer = await markdownProcessor().createRenderer({ syntaxHighlight: false })
const markup = async (text: string): Promise<string> => (await renderer.render(text)).code
const TIME = '2031-01-01T00:00:00Z'

const MOSS: PublishedNote = {
    id: 'aaaaaaaaaaaaaaaa',
    vaultPath: 'Garden/Moss.md',
    path: '/Garden/Moss',
    file: '-/note/aaaaaaaaaaaaaaaa.html',
    markdownFile: '-/md/aaaaaaaaaaaaaaaa.md',
    aliases: [],
    formerPaths: [],
    title: 'Moss',
    firstPublished: TIME,
    lastPublished: TIME,
    links: [],
    attachments: []
}

const POND: PublishedCanvas = {
    id: 'bbbbbbbbbbbbbbbb',
    vaultPath: 'Pond.canvas',
    resolverPath: 'Pond.canvas.md',
    path: '/Pond.canvas',
    file: '-/canvas/bbbbbbbbbbbbbbbb.html',
    markdownFile: '-/md/bbbbbbbbbbbbbbbb.md',
    formerPaths: [],
    title: 'Pond',
    firstPublished: TIME,
    lastPublished: TIME,
    links: [{ link: 'Garden/Moss', path: 'Garden/Moss.md' }],
    attachments: []
}

const box = { width: 800, height: 400 }

const STORED = {
    edges: [],
    nodes: [
        { ...box, id: 'moss', type: 'file', file: 'Garden/Moss.md', x: 0, y: 0 },
        // A note that this build does not publish, a canvas under a guard: withheld.
        { ...box, id: 'hid', type: 'file', file: 'Private/Quillorn ledger.md', x: 0, y: 500 },
        { ...box, id: 'held', type: 'file', file: 'Private/Brambleton.canvas', x: 0, y: 1000 },
        // What the conversion drops is in no title.
        {
            ...box,
            id: 'drops',
            type: 'text',
            text: '%%Vortmere secret%%\n`INPUT[text:Zabriel]`\n<script>Kelpwick</script>Reeds',
            x: 0,
            y: 1500
        },
        // A text card whose one line is an embed that cannot show: a chip.
        { ...box, id: 'lone', type: 'text', text: '![[Private/Thistlemoor]]', x: 0, y: 2000 },
        { ...box, id: 'link', type: 'link', url: 'https://example.org/reeds', x: 0, y: 2500 }
    ]
}

describe('a title comes only from what the page shows for a card', () => {
    test('the titles of a build: the note, the first shown line, the host; nothing withheld or dropped', async () => {
        const forms = await canvasFormsOf({
            canvases: [POND],
            notes: [MOSS],
            siteNotes: [
                {
                    vaultPath: MOSS.vaultPath,
                    path: MOSS.path,
                    markup: await markup('Soft and green.\n'),
                    links: new Map(),
                    files: new Map()
                }
            ],
            readStored: () => Promise.resolve(JSON.stringify(STORED)),
            readNote: () => Promise.resolve('Soft and green.\n'),
            markup
        })
        const html = forms.get(POND.vaultPath)?.html ?? ''
        const board = fromHtml(html, { fragment: true })
        const titles = selectAll('[data-cv-far] text', board).map((title) => toText(title))

        expect(titles).toEqual(['Moss', 'Reeds', 'example.org'])
        expect(selectAll('[data-canvas-chip]', board)).toHaveLength(3)
        for (const word of [
            'Quillorn',
            'Brambleton',
            'Vortmere',
            'Zabriel',
            'Kelpwick',
            'Thistlemoor',
            'Private'
        ]) {
            expect(html).not.toContain(word)
        }
        // No title is an attribute: no `aria-label`, no `title` on the board names a card.
        const named = selectAll('[data-cv-board] [aria-label], [data-cv-board] [title]', board)
            .map((element) =>
                String(element.properties['ariaLabel'] ?? element.properties['title'])
            )
            .filter(
                (name) =>
                    ![
                        'Zoom out',
                        'Zoom in',
                        'Show the whole canvas',
                        'Full screen',
                        'Picture'
                    ].includes(name)
            )
        expect(named).toEqual(['The board of Pond'])
        expect(selectAll('script', board)).toHaveLength(0)
    })
})
