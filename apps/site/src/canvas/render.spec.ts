import { describe, expect, test } from 'bun:test'
import type { Element } from 'hast'
import { fromHtml } from 'hast-util-from-html'
import { selectAll } from 'hast-util-select'
import { toText } from 'hast-util-to-text'
import type { PublishedCanvas, PublishedNote } from '../content-store.ts'
import { markdownProcessor } from '../rendering/markup.ts'
import { canvasFormsOf } from './canvas-pages.ts'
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
    test('five buttons with names, hidden until the script shows them', () => {
        const bars = selectAll('[data-cv-board] [data-cv-full] > [data-cv-controls]', page())
        const names = selectAll('[data-cv-controls] button', page()).map(
            (button) => button.properties['ariaLabel']
        )

        expect(bars).toHaveLength(1)
        expect(bars[0]?.properties['hidden']).toBe(true)
        // The fifth opens the pictures of the canvas (issue 170).
        expect(names).toEqual([
            'Zoom out',
            'Zoom in',
            'Show the whole canvas',
            'Full screen',
            'Picture'
        ])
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

describe('the pictures of the canvas (issue 170, D29)', () => {
    test('a disclosure button opens four choices, which wait for their script', () => {
        const [opener] = selectAll('[data-cv-controls] [data-cv-pictures]', page())
        const menus = selectAll('[data-cv-full] > [data-cv-menu]', page())
        const choices = selectAll('[data-cv-menu] button', page())

        expect(opener?.properties['ariaExpanded']).toBe('false')
        expect(menus).toHaveLength(1)
        expect(menus[0]?.properties['hidden']).toBe(true)
        expect(choices.map((choice) => toText(choice))).toEqual([
            'Copy as PNG',
            'Copy as SVG',
            'Download PNG',
            'Download SVG'
        ])
        expect(choices.map((choice) => choice.properties['dataCvExport'])).toEqual([
            'copy png',
            'copy svg',
            'download png',
            'download svg'
        ])
        expect(choices.every((choice) => choice.properties['disabled'] === true)).toBe(true)
    })

    test('a line under the bar says what happened, to a screen reader too', () => {
        const lines = selectAll('[data-cv-full] > [data-cv-status]', page())

        expect(lines).toHaveLength(1)
        expect(lines[0]?.properties['role']).toBe('status')
        expect(toText(lines[0] ?? page())).toBe('')
    })

    test('the picture names the frame of its nodes, without the room of the far names', () => {
        const [svg] = selectAll('[data-cv-picture]', page())

        expect(svg?.properties['dataCvFrame']).toBe('-68 -68 796 766')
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

// A card of a published note on the board (issue 167, the rule of WebKit):
// no element of a card on the board is positioned (`components.css`), so
// what the build writes there must need no position. At the seam of the
// build, with the Markdown processor of the site. Invented names only.

const renderer = await markdownProcessor().createRenderer({ syntaxHighlight: false })
const markup = async (text: string): Promise<string> => (await renderer.render(text)).code
const TIME = '2031-01-01T00:00:00Z'
const STILL = { path: `/-/link-previews/${'b'.repeat(64)}.webp`, width: 480, height: 270 }

/** The card of the published note `Garden/Tour.md` with this text, on the board and in the list. */
async function noteCard(source: string): Promise<{ board: Element; list: Element }> {
    const tour: PublishedNote = {
        id: 'cccccccccccccccc',
        vaultPath: 'Garden/Tour.md',
        path: '/Garden/Tour',
        file: '-/note/cccccccccccccccc.html',
        markdownFile: '-/md/cccccccccccccccc.md',
        aliases: [],
        formerPaths: [],
        title: 'Tour',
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
        links: [{ link: 'Garden/Tour', path: 'Garden/Tour.md' }],
        attachments: []
    }
    const node = {
        id: 'c',
        type: 'file',
        file: 'Garden/Tour.md',
        x: 0,
        y: 0,
        width: 600,
        height: 600
    }
    const forms = await canvasFormsOf({
        canvases: [beds],
        notes: [tour],
        siteNotes: [
            {
                vaultPath: tour.vaultPath,
                path: tour.path,
                markup: await markup(source),
                links: new Map(),
                files: new Map()
            }
        ],
        options: { previewOf: () => ({ image: STILL, title: 'A tour of the beds' }) },
        readStored: () => Promise.resolve(JSON.stringify({ edges: [], nodes: [node] })),
        readNote: () => Promise.resolve(source),
        markup
    })
    const html = forms.get(beds.vaultPath)?.html ?? ''
    const [board] = selectAll('[data-cv-board] foreignObject > div', root(html))
    const [list] = selectAll('[data-cv-list] > li', root(html))
    if (board === undefined || list === undefined) throw new Error('no card')
    return { board, list }
}

function root(html: string): Element {
    return {
        type: 'element',
        tagName: 'div',
        properties: {},
        children: fromHtml(html, { fragment: true }).children as Element['children']
    }
}

describe('a card of a published note on the board, where nothing is positioned (issue 167)', () => {
    test('the play mark of a video card stays in the flow, not over the still image', async () => {
        const { board, list } = await noteCard(
            '![Tour](https://www.youtube.com/watch?v=GardenTour1)\n'
        )

        expect(selectAll('.link-card-video .link-card-play', board)).toHaveLength(1)
        expect(selectAll('.link-card-video.link-card-with-image', board)).toHaveLength(0)
        expect(selectAll('.link-card-video .link-card-poster', board)).toHaveLength(1)
        // The list is no board: its card keeps the play mark over the image.
        expect(selectAll('.link-card-video.link-card-with-image', list)).toHaveLength(1)
    })

    test('the marks of the footnotes and their list stay off the board; another sup stays', async () => {
        const { board, list } = await noteCard(
            'Sow the beans[^1] in m<sup>2</sup> beds.\n\n[^1]: After the frost.\n'
        )

        expect(selectAll('a[data-footnote-ref]', board)).toHaveLength(0)
        expect(selectAll('[data-footnotes]', board)).toHaveLength(0)
        expect(selectAll('sup', board)).toHaveLength(1)
        expect(toText(board)).toContain('Sow the beans in m2 beds.')
        expect(toText(board)).not.toContain('After the frost.')
        // The list is no board: it keeps them.
        expect(selectAll('a[data-footnote-ref]', list)).toHaveLength(1)
        expect(selectAll('[data-footnotes]', list)).toHaveLength(1)
    })

    test('a text for screen readers only stays off the board, where it could show', async () => {
        const { board, list } = await noteCard(
            'Turn the heap <span class="sr-only">(a note for a reader)</span>weekly.\n'
        )

        expect(selectAll('.sr-only', board)).toHaveLength(0)
        expect(toText(board)).toContain('Turn the heap weekly.')
        expect(toText(board)).not.toContain('a note for a reader')
        expect(selectAll('.sr-only', list)).toHaveLength(1)
    })

    test('raw HTML with the classes of a position keeps its text, in the flow of its card', async () => {
        const { board } = await noteCard(
            '<div class="relative"><span class="absolute">Mulch</span> <span class="sticky">the</span> <span class="fixed">paths</span></div>'
        )

        expect(toText(board)).toContain('Mulch the paths')
        expect(selectAll('.absolute, .relative, .sticky, .fixed', board)).toHaveLength(4)
    })
})

// The second review of issue 167: WebKit draws an element of a card that has
// a layer of its own (a scroll box, an opacity, a z-index, a filter...)
// outside its card, and the main CSS file has no byte left. So the build
// writes the board with no such box; the list keeps the HTML of the note.

/** The text of an element, with the no-break spaces of the board as spaces. */
function words(element: Element): string {
    return toText(element).replaceAll(' ', ' ')
}

describe('a card of a published note on the board, where nothing has a layer (issue 167)', () => {
    test('a block of code wraps on the board, line by line, with its spaces; the list keeps it', async () => {
        const long = `plant(${'bean, '.repeat(60)}pea)`
        const { board, list } = await noteCard(
            `\`\`\`text\nrows:\n    north  bed\n\tsouth\n${long}\n\`\`\`\n`
        )

        expect(selectAll('pre', board)).toHaveLength(0)
        expect(selectAll('code', board)).toHaveLength(0)
        const [block] = selectAll('div.font-mono', board)
        if (block === undefined) throw new Error('no block of code')
        expect(selectAll('br', block)).toHaveLength(3)
        expect(words(block)).toBe(`rows:\n    north  bed\n        south\n${long}`)
        // A run of spaces and the start of a line keep their spaces; a single space between words can break.
        expect(toText(block)).toContain('    north  bed')
        expect(toText(block)).toContain('bean, bean')
        expect(selectAll('pre', list)).toHaveLength(1)
    })

    test('a table has no scroll box on the board, and a long word can break; the list keeps it', async () => {
        const word = 'Raspberrycanesandblackcurrants'
        const { board, list } = await noteCard(
            `| Bed | Plants |\n| --- | --- |\n| East | ${word} and leeks |\n`
        )

        const [table] = selectAll('table', board)
        if (table === undefined) throw new Error('no table')
        expect(table.properties['className']).toEqual(['overflow-hidden'])
        expect(selectAll('wbr', table).length).toBeGreaterThan(0)
        expect(toText(table)).toContain(`${word} and leeks`)
        expect(selectAll('wbr', list)).toHaveLength(0)
        expect(selectAll('table.overflow-hidden', list)).toHaveLength(0)
    })

    test('a folding block shows its content on the board with no details element', async () => {
        const { board, list } = await noteCard(
            '> [!tip]- Compost\n> Turn it weekly.\n\n<details><summary>Seeds</summary><p>Keep them dry.</p></details>\n'
        )

        expect(selectAll('details, summary', board)).toHaveLength(0)
        expect(selectAll('.callout.callout-title, .callout .callout-title', board)).toHaveLength(1)
        expect(selectAll('div.font-semibold', board)).toHaveLength(1)
        for (const text of ['Compost', 'Turn it weekly.', 'Seeds', 'Keep them dry.'])
            expect(toText(board)).toContain(text)
        expect(selectAll('details', list)).toHaveLength(2)
    })

    test('raw HTML loses on the board the classes that make a layer, and keeps its text', async () => {
        // Written with `~` for `-`: Tailwind reads this file, and the classes would add rules to the
        // main CSS file.
        const layered =
            'overflow~y~auto md:overflow~x~scroll z~50 ~z~10 hover:opacity~50 isolate blur sepia filter drop~shadow~lg backdrop~blur~sm mix~blend~multiply bg~blend~darken will~change~transform mask~radial~from~50% columns~2 [clip~path:inset(0)] motion~in properties~json graph~card skip~link'.replaceAll(
                '~',
                '-'
            )
        const { board, list } = await noteCard(
            `<div class="flex ${layered} ${'gap~2'.replace('~', '-')}">Water <span class="visually-hidden">(a note for a reader)</span>the seedlings</div>\n`
        )

        const [box] = selectAll('div.flex', board)
        if (box === undefined) throw new Error('no box')
        expect(box.properties['className']).toEqual(['flex', 'gap~2'.replace('~', '-')])
        expect(toText(board)).toContain('Water the seedlings')
        expect(toText(board)).not.toContain('a note for a reader')
        expect(selectAll('.visually-hidden', list)).toHaveLength(1)
        expect(selectAll('.isolate', list)).toHaveLength(1)
    })
})

describe('the image behind a group (issue 179, D10)', () => {
    const URL_OF_IMAGE = `/-/attachments/${'a'.repeat(64)}/meadow.png`
    const groupWith = (extra: Partial<Canvas['nodes'][number]>): Canvas => ({
        nodes: [
            {
                id: 'g',
                type: 'group',
                label: 'Meadow',
                x: 100,
                y: 50,
                width: 700,
                height: 300,
                background: 'Attachments/meadow.png',
                ...extra
            } as Canvas['nodes'][number],
            { id: 't', type: 'text', text: 'Sow beans', x: 120, y: 80, width: 200, height: 60 }
        ],
        edges: []
    })
    const image = { url: URL_OF_IMAGE, name: 'meadow.png', width: 1200, height: 800 }
    const boardOf = (canvas: Canvas, imageOf = (): typeof image | undefined => image): Element => {
        const root = fromHtml(renderCanvas(canvas, { title: 'Meadow board', cardOf, imageOf }), {
            fragment: true
        })
        const [board] = selectAll('[data-cv-picture]', {
            type: 'element',
            tagName: 'div',
            properties: {},
            children: root.children as Element['children']
        })
        if (board === undefined) throw new Error('no board')
        return board
    }

    test.each([
        // The variant of the first width at or above the width that the board gives the image.
        ['cover', 'xMidYMid slice', `/-/attachments/${'a'.repeat(64)}/w800-1/meadow.png.webp`],
        ['ratio', 'xMidYMid meet', `/-/attachments/${'a'.repeat(64)}/w480-1/meadow.png.webp`],
        [undefined, 'xMidYMid slice', `/-/attachments/${'a'.repeat(64)}/w800-1/meadow.png.webp`]
    ])(
        'with the style %p, it fills the box of the group as %s, under the frame and every card',
        (style, fit, href) => {
            const board = boardOf(
                groupWith(style === undefined ? {} : { backgroundStyle: style as 'cover' })
            )
            const [pattern] = selectAll('pattern', board)
            const [picture] = selectAll('pattern > image', board)

            expect(pattern?.properties).toMatchObject({
                id: 'cv-bg-1',
                patternUnits: 'userSpaceOnUse',
                x: '100',
                y: '50',
                width: '700',
                height: '300'
            })
            expect(picture?.properties).toEqual({
                href,
                width: '700',
                height: '300',
                preserveAspectRatio: fit
            })
            const children = board.children.filter(
                (child): child is Element => child.type === 'element'
            )
            // The image and the frame are in the group of the board, for its light (issue 306).
            const group = children.findIndex((child) => 'dataCvGroup' in child.properties)
            const boxes = selectAll('rect', children[group]).map((box) => box.properties['fill'])
            const fill = boxes.indexOf('url(#cv-bg-1)')
            const frame = boxes.indexOf('none')
            // Since issue 168 a card is a group that holds its HTML, its line and its title.
            const card = children.findIndex((child) => 'dataCvCard' in child.properties)
            expect(fill).toBeGreaterThan(-1)
            expect(fill).toBeLessThan(frame)
            expect(frame).toBeLessThan(card)
            expect(children[fill]?.properties).toMatchObject({
                x: '100',
                y: '50',
                width: '700',
                height: '300'
            })
            // Outside every card: the fault of WebKit is a fault of HTML in a foreignObject.
            expect(selectAll('foreignObject image, foreignObject pattern', board)).toHaveLength(0)
            expect(selectAll('image[class], pattern[class], image[style]', board)).toHaveLength(0)
        }
    )

    test('with the style repeat, it is drawn at its size again and again from the corner of the group', () => {
        const board = boardOf(groupWith({ backgroundStyle: 'repeat' }))
        const [pattern] = selectAll('pattern', board)

        expect(pattern?.properties).toMatchObject({
            x: '100',
            y: '50',
            width: '1200',
            height: '800'
        })
        expect(selectAll('pattern > image', board)[0]?.properties).toEqual({
            href: `/-/attachments/${'a'.repeat(64)}/w1200-1/meadow.png.webp`,
            width: '1200',
            height: '800'
        })
    })

    test('a repeat of an image with no size is drawn as a cover, with the file itself', () => {
        const board = boardOf(
            groupWith({ backgroundStyle: 'repeat' }),
            () =>
                ({
                    url: URL_OF_IMAGE.replace('.png', '.svg'),
                    name: 'meadow.svg'
                }) as typeof image
        )

        expect(selectAll('pattern > image', board)[0]?.properties).toEqual({
            href: URL_OF_IMAGE.replace('.png', '.svg'),
            width: '700',
            height: '300',
            preserveAspectRatio: 'xMidYMid slice'
        })
    })

    test('a group whose image the build does not have shows its frame and its label alone', () => {
        const board = boardOf(groupWith({ backgroundStyle: 'cover' }), () => undefined)

        expect(selectAll('pattern, image', board)).toHaveLength(0)
        expect(toText(board)).toContain('Meadow')
    })

    test('each group has a pattern of its own; the list holds nothing of an image', () => {
        const canvas: Canvas = {
            nodes: [
                ...groupWith({ backgroundStyle: 'cover' }).nodes,
                { ...(groupWith({}).nodes[0] as Canvas['nodes'][number]), id: 'h', y: 400 }
            ],
            edges: []
        }
        const html = renderCanvas(canvas, { title: 'Meadow board', cardOf, imageOf: () => image })

        expect(html.match(/<pattern id="cv-bg-\d"/gu)).toEqual([
            '<pattern id="cv-bg-1"',
            '<pattern id="cv-bg-2"'
        ])
        const list = html.slice(html.indexOf('data-cv-list'), html.indexOf('data-cv-board'))
        expect(list).not.toContain('meadow')
        expect(list).not.toContain('attachments')
    })
})

describe('a selected card lit with its edges and its neighbors (issue 176)', () => {
    /** The groups, the cards and the chips of the board in their order, by their names. */
    function boardParts(root: Element): string[] {
        return selectAll('[data-cv-group],[data-cv-card],[data-cv-chip]', root).map((part) =>
            toText(
                selectAll('text[data-cv-far],[data-cv-far] text,[data-cv-chip] text', part)[0] ??
                    part
            ).trim()
        )
    }

    /** The cards of the board in their order, by their titles. */
    function boardCards(root: Element): string[] {
        return selectAll('[data-cv-card]', root).map((card) =>
            toText(selectAll('[data-cv-far] text', card)[0] ?? card).trim()
        )
    }

    test('each edge names its two ends by their numbers among the parts of the board, a chip too', () => {
        const root = page()
        const cards = boardParts(root)
        const ends = selectAll('[data-cv-ends]', root).map((edge) =>
            String(edge.properties['dataCvEnds'])
                .split(' ')
                .map((at) => cards[Number(at)] ?? 'none')
        )

        // t to the withheld card, then the link card to the card with no text (no title).
        expect(ends).toEqual([
            ['Sow beans', NOT_PUBLISHED],
            ['example.org', '']
        ])
    })

    test('a group names what it holds, also a group in it, and a smaller group is drawn over it (issue 306)', () => {
        const box = (id: string, x: number, y: number, size: number) => ({
            id,
            x,
            y,
            width: size,
            height: size
        })
        const root = page({
            nodes: [
                { ...box('in', 20, 20, 200), type: 'group', label: 'Bed' },
                { ...box('out', 0, 0, 600), type: 'group', label: 'Garden' },
                { ...box('a', 40, 40, 60), type: 'text', text: 'Beans' },
                { ...box('b', 400, 400, 60), type: 'text', text: 'Shed' },
                { ...box('c', 900, 0, 60), type: 'text', text: 'Road' },
                { ...box('d', 450, 40, 60), type: 'withheld' }
            ],
            edges: [{ id: 'e', fromNode: 'c', toNode: 'out', label: 'leads in' }]
        })
        const parts = boardParts(root)
        const held = (at: number): string[] =>
            String(selectAll('[data-cv-group]', root)[at]?.properties['dataCvGroup'])
                .split(' ')
                .map((one) => parts[Number(one)] ?? 'none')
                .toSorted()
        expect(parts.slice(0, 2)).toEqual(['Garden', 'Bed'])
        expect(held(0)).toEqual(['Beans', 'Bed', NOT_PUBLISHED, 'Shed'])
        expect(held(1)).toEqual(['Beans'])
        const [edge] = selectAll('[data-cv-ends]', root)
        expect(
            String(edge?.properties['dataCvEnds'])
                .split(' ')
                .map((one) => parts[Number(one)])
        ).toEqual(['Road', 'Garden'])
        // The label of an edge is in it, so it dims with it; no edge takes the pointer.
        expect(selectAll('text', edge).map((label) => toText(label))).toEqual(['leads in'])
        expect(selectAll('g[pointer-events="none"] [data-cv-ends]', root)).toHaveLength(1)
        expect(selectAll('[data-cv-group] > rect[pointer-events="all"]', root)).toHaveLength(2)
    })

    test('two edges between the same two cards each name both; a card with no edge is in none', () => {
        const canvas: Canvas = {
            nodes: [
                { id: 'a', type: 'text', text: 'Beans', x: 0, y: 0, width: 100, height: 60 },
                { id: 'b', type: 'text', text: 'Peas', x: 200, y: 0, width: 100, height: 60 },
                { id: 'c', type: 'text', text: 'Kale', x: 400, y: 0, width: 100, height: 60 }
            ],
            edges: [
                { id: 'e1', fromNode: 'a', toNode: 'b' },
                { id: 'e2', fromNode: 'b', toNode: 'a', label: 'back' }
            ]
        }
        const root = page(canvas)
        const cards = boardCards(root)
        const ends = selectAll('[data-cv-ends]', root).map((edge) =>
            String(edge.properties['dataCvEnds'])
                .split(' ')
                .map((at) => cards[Number(at)])
        )

        expect(ends).toEqual([
            ['Beans', 'Peas'],
            ['Peas', 'Beans']
        ])
        expect(ends.flat()).not.toContain('Kale')
    })

    test('a card that leads to cards is described by its lines "Leads to", which name a withheld card "Not published" only', () => {
        const root = page()
        const described = selectAll('[data-cv-card][aria-describedby]', root)

        expect(described).toHaveLength(2)
        const heard = described.map((card) => {
            const id = String(card.properties['ariaDescribedBy'])
            const lines = selectAll(`[id="${id}"]`, root)
            expect(lines).toHaveLength(1)
            return toText(lines[0] ?? root)
                .replaceAll(/\s+/gu, ' ')
                .trim()
        })
        expect(heard).toEqual([`Leads to ${NOT_PUBLISHED} (costs)`, `Leads to ${EMPTY_CARD}`])
        // The lines are in the list, under the item of their card.
        for (const card of described) {
            const id = String(card.properties['ariaDescribedBy'])
            expect(selectAll(`[data-cv-list] > li > [id="${id}"]`, root)).toHaveLength(1)
        }
    })

    test('a card that leads nowhere has no description, and nothing new names a withheld card', () => {
        const html = renderCanvas(CANVAS, { title: 'Garden plan', cardOf })
        const root = page()

        expect(selectAll('[data-cv-card]:not([aria-describedby])', root)).toHaveLength(2)
        // "Not published": the chip of the board, the chip of the list and the line of its edge, as before.
        expect(html.split(NOT_PUBLISHED)).toHaveLength(4)
        // Nothing of the id of the withheld node (`w`) is on the board.
        const board = html.slice(html.indexOf('data-cv-board'))
        expect(board).not.toMatch(/"w"|\bw\b(?=")/u)
    })
})
