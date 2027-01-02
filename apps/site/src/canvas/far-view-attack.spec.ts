import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { brotliCompressSync } from 'node:zlib'
import type { Element as HastElement } from 'hast'
import { fromHtml } from 'hast-util-from-html'
import { selectAll } from 'hast-util-select'
import { toText } from 'hast-util-to-text'
import { Window } from 'happy-dom'
import type { PublishedCanvas, PublishedNote } from '../content-store.ts'
import { markdownProcessor } from '../rendering/markup.ts'
import { startBoard } from './board.ts'
import { canvasFormsOf } from './canvas-pages.ts'
import type { Canvas } from './cleaned.ts'
import { TITLE_WIDTH, titleLines } from './layout.ts'
import { renderCanvas } from './render.ts'

// The attack review of issue 168 (titles from far, text from near, a flight
// to a card), at the seams of the build (`canvasFormsOf()`, `renderCanvas()`,
// `titleLines()`) and of the module of the board (`startBoard()` in
// happy-dom). A test that fails proves a failure of the ticket; a test that
// passes stays as a guard. Invented names only.

const renderer = await markdownProcessor().createRenderer({ syntaxHighlight: false })
const markup = async (text: string): Promise<string> => (await renderer.render(text)).code
const TIME = '2031-01-01T00:00:00Z'

const FERN: PublishedNote = {
    id: 'cccccccccccccccc',
    vaultPath: 'Garden/Fern.md',
    path: '/Garden/Fern',
    file: '-/note/cccccccccccccccc.html',
    markdownFile: '-/md/cccccccccccccccc.md',
    aliases: [],
    formerPaths: [],
    title: 'Fern',
    firstPublished: TIME,
    lastPublished: TIME,
    links: [],
    attachments: []
}

const MARSH: PublishedCanvas = {
    id: 'dddddddddddddddd',
    vaultPath: 'Marsh.canvas',
    resolverPath: 'Marsh.canvas.md',
    path: '/Marsh.canvas',
    file: '-/canvas/dddddddddddddddd.html',
    markdownFile: '-/md/dddddddddddddddd.md',
    formerPaths: [],
    title: 'Marsh',
    firstPublished: TIME,
    lastPublished: TIME,
    links: [{ link: 'Garden/Fern', path: 'Garden/Fern.md' }],
    attachments: [{ link: 'Media/pond.png', key: 'k', url: '/-/a/pond.png', name: 'pond.png' }]
}

/** Text cards whose first line is hostile, each with what must never show. */
const HOSTILE: readonly (readonly [string, string, readonly string[]])[] = [
    ['comment', '%%Vortmere%%\nReed bed', ['Vortmere']],
    ['plugin block', '```dataview\nLIST FROM "Private/Quillorn"\n```\nPond life', ['Quillorn']],
    ['html comment', '<!-- Kelpwick -->\nMarsh hen', ['Kelpwick']],
    // The page shows the link text of an embed that cannot show (`not-published`,
    // before issue 168): it is the name on the edges, so it is the title too.
    ['embed', '![[Private/Thistlemoor]]\nFerns', []],
    ['raw html', '<script>Grimshaw()</script><div>Raw <b>bold</b></div>', ['Grimshaw']],
    ['heading', '# Heron watch\n\nBody of it', []],
    ['alias', '[[Private/Quillorn ledger|Soft alias]] grows', ['ledger']],
    ['footnote', 'Reeds[^1]\n\n[^1]: Wexmoor note', ['Wexmoor']],
    ['meta bind', '`INPUT[text:Zabriel]`\nOtters', ['Zabriel']]
]

function storedCanvas(): object {
    const box = { width: 900, height: 500 }
    const nodes: object[] = [{ ...box, id: 'hub', type: 'text', text: 'Hub', x: 0, y: 0 }]
    HOSTILE.forEach(([id, text], index) => {
        nodes.push({ ...box, id, type: 'text', text, x: 1000, y: index * 600 })
    })
    nodes.push(
        { ...box, id: 'fern', type: 'file', file: 'Garden/Fern.md', x: 2000, y: 0 },
        { ...box, id: 'img', type: 'file', file: 'Media/pond.png', x: 2000, y: 600 },
        { ...box, id: 'hid', type: 'file', file: 'Private/Brackwater.md', x: 2000, y: 1200 },
        { ...box, id: 'lnk', type: 'link', url: 'https://example.org/reeds', x: 2000, y: 1800 },
        { ...box, id: 'bad', type: 'link', url: 'javascript:alert(1)', x: 2000, y: 2400 },
        {
            ...box,
            id: 'usr',
            type: 'link',
            url: 'https://mallow@example.org/x',
            x: 2000,
            y: 3000
        }
    )
    const edges = nodes.slice(1).map((node, index) => ({
        id: `e${String(index)}`,
        fromNode: 'hub',
        toNode: Reflect.get(node, 'id') as string
    }))
    return { nodes, edges }
}

async function forms(): Promise<{ html: string; markdown: string }> {
    const built = await canvasFormsOf({
        canvases: [MARSH],
        notes: [FERN],
        siteNotes: [
            {
                vaultPath: FERN.vaultPath,
                path: FERN.path,
                markup: await markup('Green fronds.\n'),
                links: new Map(),
                files: new Map()
            }
        ],
        readStored: () => Promise.resolve(JSON.stringify(storedCanvas())),
        readNote: () => Promise.resolve('Green fronds.\n'),
        markup
    })
    const form = built.get(MARSH.vaultPath)
    if (form === undefined) throw new Error('no canvas page')
    return form
}

describe('attack 1: what a title can hold', () => {
    test('each far title is the name on the edges of its card, and nothing hidden reaches the board', async () => {
        const { html } = await forms()
        const tree = fromHtml(html, { fragment: true })
        const edgeNames = selectAll('[data-cv-list] a[href^="#canvas-card-"]', tree).map((link) =>
            toText(link)
        )
        const titles = selectAll('[data-cv-card] [data-cv-far] text', tree).map((title) =>
            selectAll('tspan', title)
                .map((line) => toText(line))
                .join(' ')
        )
        expect(titles.length).toBeGreaterThan(5)
        // The hub is named on no edge: every other card is.
        for (const title of titles.filter((name) => name !== 'Hub')) {
            const bare = title.endsWith('…') ? title.slice(0, -1) : title
            const match = edgeNames.find((name) => name.replace(/\s+/gu, ' ').startsWith(bare))
            expect(match, title).toBeDefined()
        }
        for (const [, , hidden] of HOSTILE) {
            for (const word of hidden) {
                expect(titles.join(' '), word).not.toContain(word)
                // The text of a footnote is in the list; the rest is nowhere.
                if (word !== 'Wexmoor') expect(html, word).not.toContain(word)
            }
        }
        for (const word of ['Brackwater', 'mallow', 'javascript'])
            expect(html, word).not.toContain(word)
        // No title in an attribute of the board: aria-label, title, data-*.
        const words = titles
            .flatMap((title) => title.split(/\s+/u))
            .filter((word) => word.length > 3)
        for (const element of selectAll('[data-cv-board], [data-cv-board] *', tree)) {
            for (const [name, value] of Object.entries(element.properties)) {
                if (!/^(aria|title|data)/u.test(name)) continue
                // The address of a card (issue 177) is the id of its node in the canvas file,
                // which this canvas names after its words: it is that id and nothing else.
                if (name === 'dataCvCard') {
                    const ids = ['hub', 'fern', 'img', 'lnk', 'usr', ...HOSTILE.map(([id]) => id)]
                    expect(['', ...ids.map((id) => `card-${id}`)]).toContain(String(value))
                    continue
                }
                for (const word of words) {
                    if (word === 'Marsh') continue
                    expect(String(value), `${name} holds ${word}`).not.toContain(word)
                }
            }
        }
    })

    test('the bytes of a title: markup characters, bidi and control characters stay text', () => {
        const nasty = 'Tom & "Jerry" <b>x</b> ]]> ‮evil‬ \u0007bell 😀 漢字'
        const html = renderCanvas(
            {
                nodes: [
                    { id: 'n', type: 'text', text: nasty, x: 0, y: 0, width: 2000, height: 600 }
                ],
                edges: []
            },
            { title: 'Bytes', cardOf: () => ({ title: nasty, html: '<p>x</p>' }) }
        )
        const tree = fromHtml(html, { fragment: true })
        expect(selectAll('[data-cv-far] b', tree)).toHaveLength(0)
        // The raw lines of the title: every character kept, the markup escaped.
        const lines = [...html.matchAll(/<tspan [^>]*>([^<]*)<\/tspan>/gu)].map((m) => m[1])
        const decoded = (lines.join(' ') || '')
            .replaceAll('&lt;', '<')
            .replaceAll('&gt;', '>')
            .replaceAll('&quot;', '"')
            .replaceAll('&amp;', '&')
        expect(decoded).toBe(nasty.replace(/\s+/gu, ' '))
        expect(html).not.toContain(']]>')
    })

    test('the cut never splits a surrogate pair or an escape', () => {
        const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u
        for (const title of [
            Array.from({ length: 80 }, () => '😀🌿').join(' '),
            Array.from({ length: 80 }, () => 'a&b').join(' '),
            Array.from({ length: 80 }, () => '漢字').join(' ')
        ]) {
            const shown = titleLines(title, { x: 0, y: 0, width: 1200, height: 600 })
            const text = shown?.lines.join(' ') ?? ''
            expect(lone.test(text)).toBe(false)
            expect(text.endsWith('…')).toBe(true)
        }
    })

    // FAILS on c862a542: a title of one word is never cut (the cut works word
    // by word and always keeps the first word), so a word of 300 characters,
    // or a CJK sentence with no space, shows whole at a size of 1 or 2 units.
    test('a one-word title of 300 characters, or a CJK sentence, is cut to sixty narrow characters', () => {
        for (const title of ['x'.repeat(300), '漢'.repeat(120)]) {
            const shown = titleLines(title, { x: 0, y: 0, width: 1600, height: 900 })
            const text = shown?.lines.join('') ?? ''
            let width = 0
            for (const character of text) width += /\p{Ideographic}/u.test(character) ? 1 : 0.6
            expect(text.endsWith('…'), title.slice(0, 4)).toBe(true)
            expect(width, title.slice(0, 4)).toBeLessThanOrEqual(TITLE_WIDTH + 1)
            expect(shown?.size ?? 0, title.slice(0, 4)).toBeGreaterThan(20)
        }
    })

    test('the name of a group keeps its bytes as text', () => {
        const label = 'A <i>&amp; "group" ]]>'
        const html = renderCanvas(
            {
                nodes: [{ id: 'g', type: 'group', label, x: 0, y: 0, width: 3000, height: 2000 }],
                edges: []
            },
            { title: 'Group', cardOf: () => ({ title: '', html: '' }) }
        )
        const tree = fromHtml(html, { fragment: true })
        const names = selectAll('[data-cv-picture] > text', tree).map((text) => toText(text))
        expect(names).toEqual([label, label])
        expect(selectAll('[data-cv-picture] i', tree)).toHaveLength(0)
    })
})

/** A canvas of `count` invented cards, each with its own text and one link. */
function manyCards(count: number): { canvas: Canvas; texts: string[] } {
    const texts: string[] = []
    const nodes: Canvas['nodes'] = Array.from({ length: count }, (_, index) => {
        const text = `Plot ${String(index)} holds sorrel${String(index)}x`
        texts.push(text)
        return {
            id: `n${String(index)}`,
            type: 'text' as const,
            text,
            x: (index % 20) * 700,
            y: Math.floor(index / 20) * 500,
            width: 600,
            height: 400
        }
    })
    return { canvas: { nodes, edges: [] }, texts }
}

function renderMany(count: number): { html: string; texts: string[] } {
    const { canvas, texts } = manyCards(count)
    const html = renderCanvas(canvas, {
        title: 'Allotments',
        cardOf: (node) => {
            const text = node.type === 'text' ? node.text : ''
            return { title: text, html: `<p>${text} <a href="/Garden/Fern">fern</a></p>` }
        }
    })
    return { html, texts }
}

describe('attack 2 and 4: a canvas of 400 cards, with no script', () => {
    test('the bytes, the elements and the stops of the keys of the board (numbers for the report)', () => {
        const { html } = renderMany(400)
        const tree = fromHtml(html, { fragment: true })
        const raw = new TextEncoder().encode(html).length
        const brotli = brotliCompressSync(html).length
        const elements = selectAll('*', tree).length
        console.warn(
            `MEASURE 400 cards: ${String(raw)} bytes raw, ${String(brotli)} with Brotli, ${String(elements)} elements`
        )
        expect(selectAll('[data-cv-card]', tree)).toHaveLength(400)
    })

    test('the list holds every text, the board every title, the search body the list', () => {
        const { html, texts } = renderMany(400)
        const tree = fromHtml(html, { fragment: true })
        const [list] = selectAll('[data-cv-list]', tree)
        const listed = toText(list as HastElement)
        for (const text of texts) expect(listed).toContain(text)
        expect((list as HastElement).properties['dataPagefindBody']).toBe('')
        const titles = selectAll('[data-cv-far] text', tree).map((title) =>
            selectAll('tspan', title)
                .map((line) => toText(line))
                .join(' ')
        )
        expect(titles).toEqual(texts)
    })

    test('the Markdown form holds every text of the build', async () => {
        const { markdown } = await forms()
        for (const text of ['Reed bed', 'Pond life', 'Heron watch', 'Body of it', 'Otters']) {
            expect(markdown).toContain(text)
        }
    })
})

// The module of the board, in happy-dom (it draws nothing: the picture gets a size).

let window: Window
let document: Document

beforeEach(() => {
    window = new Window({ url: 'https://notes.dsebastien.net/Marsh.canvas' })
    document = window.document as unknown as Document
})

afterEach(async () => {
    await window.happyDOM.close()
})

function live(html: string, width = 800): SVGSVGElement {
    document.body.innerHTML = `<main>${html}</main>`
    const figure = document.querySelector<HTMLElement>('[data-cv-board]')
    const picture = document.querySelector<SVGSVGElement>('[data-cv-picture]')
    if (figure === null || picture === null) throw new Error('no board')
    picture.setAttribute('tabindex', '0')
    const { width: w, height: h } = picture.viewBox.baseVal
    Object.defineProperty(picture, 'getBoundingClientRect', {
        value: () => ({
            left: 0,
            top: 0,
            x: 0,
            y: 0,
            width,
            height: (width * h) / w,
            right: width,
            bottom: (width * h) / w
        })
    })
    if (startBoard(figure) === undefined) throw new Error('the board did not start')
    return picture
}

function viewBox(picture: SVGSVGElement): number[] {
    return (picture.getAttribute('viewBox') ?? '').split(' ').map(Number)
}

function send(target: Element, event: Event): boolean {
    target.dispatchEvent(event)
    return !event.defaultPrevented
}

const TWO: Canvas = {
    nodes: [
        { id: 'a', type: 'text', text: 'A', x: 0, y: 0, width: 300, height: 100 },
        { id: 'b', type: 'text', text: 'B', x: 404, y: 104, width: 300, height: 100 }
    ],
    edges: []
}

describe('attack 5: the flight', () => {
    // FAILS on c862a542: `fly()` takes the first `rect` of the card in the
    // order of the document, and the HTML of the card comes first: a diagram
    // of the card (an SVG with a `rect`, as the site draws a Mermaid block)
    // gives its own box, so the flight goes to the wrong place.
    test('a card whose text holds a diagram flies to the card, not to a box of the diagram', async () => {
        const diagram = await markup('```mermaid\nflowchart LR\n  Sow --> Reap\n```\n')
        expect(diagram).toContain('<rect')
        const plain = live(
            renderCanvas(TWO, { title: 'Two', cardOf: () => ({ title: 'B', html: '<p>B</p>' }) })
        )
        send(
            plain.querySelectorAll('[data-cv-card]')[1] as Element,
            new window.MouseEvent('click', { bubbles: true, cancelable: true }) as unknown as Event
        )
        const expected = viewBox(plain)
        const picture = live(
            renderCanvas(TWO, {
                title: 'Two',
                cardOf: (node) => ({ title: 'B', html: node.id === 'b' ? diagram : '<p>A</p>' })
            })
        )
        send(
            picture.querySelectorAll('[data-cv-card]')[1] as Element,
            new window.MouseEvent('click', { bubbles: true, cancelable: true }) as unknown as Event
        )
        expect(viewBox(picture)).toEqual(expected)
    })

    // A click that ends a drag flies nowhere, also when the capture of the
    // pointer gives it to the picture (the case of commit c862a542).
    test('the click that ends a drag does not fly, also when the picture gets it', () => {
        const picture = live(
            renderCanvas(TWO, { title: 'Two', cardOf: () => ({ title: 'B', html: '<p>B</p>' }) })
        )
        const card = picture.querySelectorAll('[data-cv-card]')[1] as Element
        const under = card.querySelector('[data-cv-far] rect')
        Object.defineProperty(document, 'elementFromPoint', { value: () => under })
        Object.defineProperty(picture, 'setPointerCapture', { value: () => undefined })
        const pointer = (type: string, x: number, y: number, buttons: number): void => {
            send(
                card,
                new window.PointerEvent(type, {
                    pointerId: 1,
                    pointerType: 'mouse',
                    button: 0,
                    buttons,
                    clientX: x,
                    clientY: y,
                    bubbles: true,
                    cancelable: true
                }) as unknown as Event
            )
        }
        pointer('pointerdown', 500, 150, 1)
        pointer('pointermove', 470, 140, 1)
        pointer('pointermove', 440, 130, 1)
        pointer('pointerup', 440, 130, 0)
        const dragged = viewBox(picture)
        send(
            picture,
            new window.MouseEvent('click', {
                bubbles: true,
                cancelable: true,
                clientX: 440,
                clientY: 130
            }) as unknown as Event
        )
        expect(viewBox(picture)).toEqual(dragged)
    })

    test('a card with a width or a height of 0: Enter gives a view with numbers', () => {
        const picture = live(
            renderCanvas(
                {
                    nodes: [
                        { id: 'a', type: 'text', text: 'A', x: 0, y: 0, width: 0, height: 100 },
                        { id: 'b', type: 'text', text: 'B', x: 400, y: 0, width: 300, height: 0 },
                        { id: 'c', type: 'text', text: 'C', x: 0, y: 300, width: 300, height: 100 }
                    ],
                    edges: []
                },
                { title: 'Zero', cardOf: (node) => ({ title: node.id, html: '<p>x</p>' }) }
            )
        )
        for (const card of picture.querySelectorAll('[data-cv-card]')) {
            send(
                card,
                new window.KeyboardEvent('keydown', {
                    key: 'Enter',
                    bubbles: true,
                    cancelable: true
                }) as unknown as Event
            )
            for (const value of viewBox(picture)) expect(Number.isFinite(value)).toBe(true)
        }
    })

    test('twenty rounds of a click on a card and 0 give the same two views', () => {
        const { html } = renderMany(60)
        const picture = live(html, 390)
        const whole = picture.getAttribute('viewBox')
        const card = picture.querySelectorAll('[data-cv-card]')[37] as Element
        const views = new Set<string>()
        for (let round = 0; round < 20; round += 1) {
            send(
                card,
                new window.MouseEvent('click', {
                    bubbles: true,
                    cancelable: true
                }) as unknown as Event
            )
            views.add(picture.getAttribute('viewBox') ?? '')
            send(
                picture,
                new window.KeyboardEvent('keydown', {
                    key: '0',
                    bubbles: true,
                    cancelable: true
                }) as unknown as Event
            )
            expect(picture.getAttribute('viewBox')).toBe(whole)
        }
        expect(views.size).toBe(1)
    })

    test('400 cards: each is one stop of the keys once the module runs (numbers for the report)', () => {
        const { html } = renderMany(400)
        const picture = live(html, 1440)
        const cards = [...picture.querySelectorAll('[data-cv-card]')].filter(
            (card) => card.getAttribute('tabindex') === '0'
        ).length
        const links = picture.querySelectorAll('foreignObject a').length
        console.warn(
            `MEASURE 400 cards: ${String(cards)} card stops far; near also ${String(links)} links`
        )
        expect(cards).toBe(400)
    })
})
