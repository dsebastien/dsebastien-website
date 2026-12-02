import { describe, expect, test } from 'bun:test'
import { fromHtml } from 'hast-util-from-html'
import { selectAll } from 'hast-util-select'
import type { PublishedCanvas, PublishedNote } from '../content-store.ts'
import { markdownProcessor } from '../rendering/markup.ts'
import { canvasFormsOf } from './canvas-pages.ts'

// Attacks on the image behind a group in the build (issue 179): a hostile or
// stale store whose groups name texts with markup, addresses of another host,
// a note, a file that is not an image, or an image of another canvas. The
// background, a vault path, must never reach the page or the Markdown form,
// and no markup or request to another host may come from it. Invented names only.

const TIME = '2031-01-01T00:00:00Z'
const KEY = 'a'.repeat(64)
const OTHER_KEY = 'b'.repeat(64)
const HOSTILE = `Secret folder/"><script>alert(1)</script>url(https://evil.example/x.png)'.png`
const QUOTED_NAME = `meadow" onload="alert(1).png`

const renderer = await markdownProcessor().createRenderer({ syntaxHighlight: false })
const markup = async (text: string): Promise<string> => (await renderer.render(text)).code

const tour: PublishedNote = {
    id: 'cccccccccccccccc',
    vaultPath: 'Garden/Tour.png.md',
    path: '/Garden/Tour.png',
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

const canvasOf = (id: string, vaultPath: string, attachments: PublishedCanvas['attachments']) =>
    ({
        id,
        vaultPath,
        resolverPath: `${vaultPath}.md`,
        path: `/${vaultPath}`,
        file: `-/canvas/${id}.html`,
        markdownFile: `-/md/${id}.md`,
        formerPaths: [],
        title: 'Beds',
        firstPublished: TIME,
        lastPublished: TIME,
        links: [],
        attachments
    }) satisfies PublishedCanvas

const beds = canvasOf('dddddddddddddddd', 'Beds.canvas', [
    {
        link: HOSTILE,
        key: KEY,
        url: `/-/attachments/${KEY}/${QUOTED_NAME}`,
        name: QUOTED_NAME,
        width: 1200,
        height: 800
    },
    {
        link: 'Private/ledger.png',
        key: KEY,
        url: `/-/attachments/${KEY}/ledger.html`,
        name: 'ledger.html'
    }
])
const other = canvasOf('eeeeeeeeeeeeeeee', 'Other.canvas', [
    {
        link: 'Hidden/other-image.png',
        key: OTHER_KEY,
        url: `/-/attachments/${OTHER_KEY}/other-image.png`,
        name: 'other-image.png',
        width: 400,
        height: 300
    }
])

const group = (id: string, background: string, y: number): Record<string, unknown> => ({
    id,
    type: 'group',
    label: `Group ${id}`,
    background,
    backgroundStyle: 'cover',
    x: 0,
    y,
    width: 600,
    height: 300
})

async function forms(): Promise<{ html: string; markdown: string }> {
    const stored = JSON.stringify({
        edges: [],
        nodes: [
            group('hostile', HOSTILE, 0),
            group('note', tour.vaultPath, 400),
            group('html', 'Private/ledger.png', 800),
            group('other', 'Hidden/other-image.png', 1200),
            group('nothing', 'Secret folder/never.png', 1600)
        ]
    })
    const all = await canvasFormsOf({
        canvases: [beds, other],
        notes: [tour],
        siteNotes: [
            {
                vaultPath: tour.vaultPath,
                path: tour.path,
                markup: await markup('# Tour'),
                links: new Map(),
                files: new Map()
            }
        ],
        options: { previewOf: () => undefined },
        readStored: (path) =>
            Promise.resolve(
                path === beds.vaultPath ? stored : JSON.stringify({ edges: [], nodes: [] })
            ),
        readNote: () => Promise.resolve('# Tour'),
        markup
    })
    const found = all.get(beds.vaultPath)
    if (found === undefined) throw new Error('no forms')
    return found
}

describe('attacks on the image behind a group in the build (issue 179)', () => {
    test('a hostile background names no path, injects no markup and loads nothing of another host', async () => {
        const { html, markdown } = await forms()
        const page = fromHtml(html, { fragment: true })

        for (const text of [html, markdown]) {
            expect(text).not.toContain('Secret folder')
            expect(text).not.toContain('evil.example')
            expect(text).not.toContain('<script')
            expect(text).not.toContain('Private/')
            expect(text).not.toContain('Hidden/')
            expect(text).not.toContain('Tour.png.md')
            expect(text).not.toContain('never.png')
        }
        expect(selectAll('script, [onload]', page)).toHaveLength(0)
        // Only the hostile group has an image: an image attachment of this canvas.
        const images = selectAll('pattern > image', page)
        expect(images).toHaveLength(1)
        expect(String(images[0]?.properties['href'])).toStartWith(`/-/attachments/${KEY}/`)
        expect(html).not.toContain('ledger.html')
        expect(html).not.toContain('other-image')
    })
})
