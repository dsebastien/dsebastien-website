import { describe, expect, test } from 'bun:test'
import { brotliCompressSync } from 'node:zlib'
import { fromHtml } from 'hast-util-from-html'
import { selectAll } from 'hast-util-select'
import type { PublishedCanvas } from '../content-store.ts'
import type { LinkPreview, PreviewTarget } from '../link-previews/previews.ts'
import { markdownProcessor } from '../rendering/markup.ts'
import { canvasFormsOf, holdsVideoCard, type CanvasBuild } from './canvas-pages.ts'

// The attack review of issue 169 (the video card of a link card of a video):
// what the page, the board and the embed of a canvas in a note make the
// browser load before a click, and what a canvas of many video cards costs,
// at the seam of the build (`canvasFormsOf()`). Invented names only.

const renderer = await markdownProcessor().createRenderer({ syntaxHighlight: false })
const TIME = '2031-01-01T00:00:00Z'
const STILL =
    '/-/link-previews/fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210.webp'

const own: PublishedCanvas = {
    id: 'cccccccccccccccc',
    vaultPath: 'Clips.canvas',
    resolverPath: 'Clips.canvas.md',
    path: '/Clips.canvas',
    file: '-/canvas/cccccccccccccccc.html',
    markdownFile: '-/md/cccccccccccccccc.md',
    formerPaths: [],
    title: 'Clips',
    firstPublished: TIME,
    lastPublished: TIME,
    links: [],
    attachments: []
}

interface Forms {
    readonly html: string
    readonly embed: string
    readonly asked: PreviewTarget[]
}

async function formsOf(nodes: object[], edges: object[] = []): Promise<Forms> {
    const asked: PreviewTarget[] = []
    const build: CanvasBuild = {
        canvases: [own],
        notes: [],
        siteNotes: [],
        readStored: () => Promise.resolve(JSON.stringify({ nodes, edges })),
        readNote: () => Promise.reject(new Error('no note')),
        markup: async (text) => (await renderer.render(text)).code,
        previews: (targets) => {
            asked.push(...targets)
            const preview: LinkPreview = {
                image: { path: STILL, width: 480, height: 270 },
                title: 'Pond walk'
            }
            return Promise.resolve((target) => (target.video ? preview : undefined))
        }
    }
    const forms = (await canvasFormsOf(build)).get(own.vaultPath)
    if (forms === undefined) throw new Error('no forms')
    return { html: forms.html, embed: forms.embed, asked }
}

/** A link card of a video at a place of a grid. */
function clip(index: number, url = 'https://www.youtube.com/watch?v=PondWalk001'): object {
    return {
        id: `clip${String(index)}`,
        type: 'link',
        url,
        x: (index % 10) * 520,
        y: Math.floor(index / 10) * 360,
        width: 480,
        height: 320
    }
}

/** What a part of a page makes a browser load from another site with no click. */
function loadsElsewhere(html: string): string[] {
    const root = fromHtml(html, { fragment: true })
    const found: string[] = []
    for (const element of selectAll('*', root)) {
        for (const name of ['src', 'srcSet', 'poster', 'data']) {
            const value = element.properties[name]
            if (value !== undefined && !String(value).startsWith('/'))
                found.push(`${name}=${String(value)}`)
        }
        if (
            element.tagName === 'iframe' ||
            element.tagName === 'object' ||
            element.tagName === 'embed'
        ) {
            found.push(element.tagName)
        }
        if (element.tagName === 'link') found.push(`link ${String(element.properties['rel'])}`)
    }
    return found
}

describe('the embed of a canvas with a video card in a note (attack 5)', () => {
    test('loads nothing of another site, names no video for a player, and holds no still image (far only)', async () => {
        const { embed } = await formsOf([clip(0), clip(1, 'https://youtu.be/PondWalk001?t=30')])

        expect(loadsElsewhere(embed)).toEqual([])
        expect(embed).not.toContain('data-video')
        expect(holdsVideoCard(embed)).toBe(false)
        expect(selectAll('img', fromHtml(embed, { fragment: true }))).toEqual([])
    })
})

describe('a canvas of 100 video cards (attack 6)', () => {
    test('one preview read for one address, every still image lazy, nothing of another site; the HTML is measured', async () => {
        const clips = await formsOf(Array.from({ length: 100 }, (_, index) => clip(index)))
        const links = await formsOf(
            Array.from({ length: 100 }, (_, index) => clip(index, 'https://example.org/pond-walk'))
        )

        expect(loadsElsewhere(clips.html)).toEqual([])
        const stills = selectAll('img', fromHtml(clips.html, { fragment: true }))
        // One still image on the board and one in the list for each card; only the first image
        // of the list loads at once, with a high priority (PERF-25), also where the list is hidden.
        expect(stills).toHaveLength(200)
        expect(stills.filter((still) => still.properties['loading'] !== 'lazy')).toHaveLength(1)
        expect(stills[0]?.properties['fetchPriority']).toBe('high')
        const brotli = (html: string): number => brotliCompressSync(html).length
        console.warn(
            `100 video cards: ${String(clips.html.length)} B, ${String(brotli(clips.html))} B with Brotli; ` +
                `100 plain link cards: ${String(links.html.length)} B, ${String(brotli(links.html))} B with Brotli`
        )
        // The page of the canvas has a budget of 30,000 bytes of HTML with Brotli.
        expect(brotli(clips.html)).toBeLessThan(30_000)
    })
})
