import { describe, expect, test } from 'bun:test'
import type { Element, Root, RootContent } from 'hast'
import { fromHtml } from 'hast-util-from-html'
import type { PublishedCanvas } from '../content-store.ts'
import type { LinkPreview, PreviewTarget } from '../link-previews/previews.ts'
import { markdownProcessor } from '../rendering/markup.ts'
import { canvasFormsOf, holdsVideoCard, type CanvasBuild } from './canvas-pages.ts'

// The video card of a link card of a video (issue 169, D9, D24, CARD-09,
// point 15 of "The build" of the canonical form), at the seam of the build:
// the page of an invented canvas, its list and its board, its Markdown form,
// and the previews that the build asks for. Invented names only.

const renderer = await markdownProcessor().createRenderer({ syntaxHighlight: false })
const markup = async (text: string): Promise<string> => (await renderer.render(text)).code

const TIME = '2031-01-01T00:00:00Z'
const BOX = { x: 0, y: 0, width: 480, height: 320 }
const TOUR = 'https://www.youtube.com/watch?v=GardenTour1'
const STILL =
    '/-/link-previews/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.webp'

const own: PublishedCanvas = {
    id: 'dddddddddddddddd',
    vaultPath: 'Videos.canvas',
    resolverPath: 'Videos.canvas.md',
    path: '/Videos.canvas',
    file: '-/canvas/dddddddddddddddd.html',
    markdownFile: '-/md/dddddddddddddddd.md',
    formerPaths: [],
    title: 'Videos',
    firstPublished: TIME,
    lastPublished: TIME,
    links: [],
    attachments: []
}

/** The stored link card `v` with this address. */
function card(url: string): object {
    return { id: 'v', type: 'link', url, ...BOX }
}

interface Forms {
    html: string
    markdown: string
    /** The targets that the build asked previews for. */
    asked: PreviewTarget[]
}

/** The forms of the invented canvas with these stored nodes, with the previews of a fake reader. */
async function formsOf(
    nodes: object[],
    previews: ReadonlyMap<string, LinkPreview> = new Map()
): Promise<Forms> {
    const asked: PreviewTarget[] = []
    const build: CanvasBuild = {
        canvases: [own],
        notes: [],
        siteNotes: [],
        readStored: () => Promise.resolve(JSON.stringify({ edges: [], nodes })),
        readNote: () => Promise.reject(new Error('no note')),
        markup,
        previews: (targets) => {
            asked.push(...targets)
            return Promise.resolve((target) =>
                target.video ? previews.get(target.url) : undefined
            )
        }
    }
    const forms = (await canvasFormsOf(build)).get(own.vaultPath)
    if (forms === undefined) throw new Error('no forms')
    return { html: forms.html, markdown: forms.markdown, asked }
}

/** The list of the page, and the board. */
function partsOf(html: string): { list: string; board: string } {
    const start = html.indexOf('<ol class="cv-list')
    const end = html.indexOf('</ol>', start)
    return { list: html.slice(start, end), board: html.slice(html.indexOf('<figure')) }
}

/** Every element of a tree. */
function elementsOf(tree: Root): Element[] {
    const found: Element[] = []
    const visit = (nodes: readonly RootContent[]): void => {
        for (const node of nodes) {
            if (node.type !== 'element') continue
            found.push(node)
            visit(node.children)
        }
    }
    visit(tree.children)
    return found
}

/** The number of video cards with a player in a part of the page. */
function players(part: string): number {
    return part.split(' data-video-id="').length - 1
}

describe('a link card of a video (issue 169)', () => {
    test('is the video card of a note in the list and on the board: the still image of the build, the title, YouTube; the video for the player in the list only', async () => {
        const { html, asked } = await formsOf(
            [card(TOUR)],
            new Map([
                [
                    TOUR,
                    {
                        image: { path: STILL, width: 480, height: 270 },
                        title: 'A tour of the garden'
                    }
                ]
            ])
        )
        const { list, board } = partsOf(html)
        // The player is in the list only: on the board, WebKit draws a frame outside its card.
        expect(players(list)).toBe(1)
        expect(list).toContain('data-video-id="GardenTour1"')
        expect(players(board)).toBe(0)
        expect(board).not.toContain('data-video')
        for (const part of [list, board]) {
            expect(part).toContain(`<a class="link-card-link" href="${TOUR}">`)
            expect(part).toContain(`src="${STILL}"`)
            expect(part).toContain('class="link-card-poster"')
            expect(part).toContain('<span class="link-card-title">A tour of the garden</span>')
            expect(part).toContain('<span class="link-card-source">YouTube</span>')
        }
        // The board keeps no layer: the play mark is in the flow under the still image (point 9).
        expect(board).not.toContain('link-card-with-image')
        // The build asked the preview of this address, as a video.
        expect(asked).toEqual([{ url: TOUR, video: true }])
        // No frame and no address of another site that loads: only the link.
        expect(html).not.toContain('<iframe')
        expect(html).not.toContain('youtube-nocookie')
        expect(html).not.toMatch(/(?:src|srcset)="https?:/u)
    })

    test('with no preview it is the video card with its address as its title, and a link to the video', async () => {
        const { html } = await formsOf([card(TOUR)])
        const { list } = partsOf(html)
        expect(players(list)).toBe(1)
        expect(list).not.toContain('<img')
        expect(list).toContain(
            `<span class="link-card-title">${TOUR.replaceAll('&', '&#x26;')}</span>`
        )
    })

    test('from far its title is the host, and its name in the Markdown form does not change', async () => {
        const { html, markdown } = await formsOf([card(TOUR)])
        expect(html).toMatch(/<g data-cv-far>.*?www\.youtube\.com.*?<\/g>/u)
        expect(markdown).toContain(`[www.youtube.com](<${TOUR}>)`)
        expect(markdown).not.toContain('YouTube')
    })

    test('the start of the video goes to the player', async () => {
        const { html } = await formsOf([card('https://youtu.be/GardenTour1?t=1m30s')])
        expect(html).toContain('data-video-id="GardenTour1" data-video-start="90"')
    })

    test('every other link card stays a plain link with its host and its address, and asks no preview of a video', async () => {
        for (const url of [
            'https://example.org/seeds',
            // No video: a channel, the home page of the host, an id of another form.
            'https://www.youtube.com/@garden-club',
            'https://www.youtube.com/',
            'https://www.youtube.com/watch?v=short',
            // A host that only starts as the host of the videos.
            'https://www.youtube.com.example/watch?v=GardenTour1',
            // A note shows no card for an address of a video that is not secure.
            'http://www.youtube.com/watch?v=GardenTour1'
        ]) {
            const { html, asked } = await formsOf([card(url)])
            expect(players(html)).toBe(0)
            expect(html).not.toContain('link-card')
            expect(html).toContain(`rel="noopener">${new URL(url).host}</a>`)
            expect(asked.filter((target) => target.video)).toEqual([])
        }
    })

    test('an address with hostile bytes is a value of an attribute, and a start that is not a time is left out', async () => {
        const url = 'https://www.youtube.com/watch?v=GardenTour1&t="><script>alert(1)</script>'
        const { html } = await formsOf([card(url)])
        expect(players(html)).toBe(1)
        expect(html).not.toContain('data-video-start')
        // Read as a browser reads it: the address is the value of the link, and makes no element.
        const elements = elementsOf(fromHtml(html, { fragment: true }))
        expect(elements.filter((element) => element.tagName === 'script')).toEqual([])
        const links = elements.filter((element) =>
            String(element.properties['className']).includes('link-card-link')
        )
        expect(links.map((element) => element.properties['href'])).toEqual([url, url])
        // On the board the address is the link alone.
        expect(partsOf(html).board).not.toContain('data-video')
    })

    test('a withheld card stays a chip, also when its address was a video: nothing of it reaches the page', async () => {
        for (const node of [
            // A stale store: an address with user information, an address in capital letters.
            card('https://viewer@www.youtube.com/watch?v=GardenTour1'),
            card('HTTPS://www.youtube.com/watch?v=GardenTour1'),
            // The tool withheld it.
            { id: 'v', type: 'withheld', ...BOX }
        ]) {
            const { html, markdown, asked } = await formsOf([node])
            expect(html).toContain('data-canvas-chip')
            for (const text of ['GardenTour1', 'youtube', 'YouTube', 'viewer', 'data-video']) {
                expect(html).not.toContain(text)
                expect(markdown).not.toContain(text)
            }
            expect(asked).toEqual([])
        }
    })

    test('the page holds a video card with a player only when a card is one', async () => {
        expect(holdsVideoCard((await formsOf([card(TOUR)])).html)).toBe(true)
        for (const url of ['https://example.org/seeds', 'https://www.youtube.com/@garden-club']) {
            expect(holdsVideoCard((await formsOf([card(url)])).html)).toBe(false)
        }
        // A text that names the attribute is text, not a card.
        const text = { id: 't', type: 'text', text: '<div data-video-id="GardenTour1">', ...BOX }
        expect(holdsVideoCard((await formsOf([text])).html)).toBe(false)
    })
})
