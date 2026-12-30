import { expect, test } from 'bun:test'
import { fromHtml } from 'hast-util-from-html'
import { selectAll } from 'hast-util-select'
import type { PublishedCanvas } from '../content-store.ts'
import { markdownProcessor } from '../rendering/markup.ts'
import { SitePages } from '../rendering/page.ts'
import { canvasFormsOf } from './canvas-pages.ts'

// Issue 176 with issue 166 (the probe of the attack review of 176, on a merge
// with 166): an embed of a canvas in a note has no list and no script, so its
// board names no description (`aria-describedby`) and no ends of an edge
// (`data-cv-ends`), which nothing there could read. Invented names only.

test('an embed of a canvas whose card leads to another card names no id and no ends', async () => {
    const TIME = '2031-01-01T00:00:00Z'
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
        links: [],
        attachments: []
    }
    const renderer = await markdownProcessor().createRenderer({ syntaxHighlight: false })
    const markup = async (text: string): Promise<string> => (await renderer.render(text)).code
    const stored = {
        nodes: [
            { id: 'a', type: 'text', text: 'Reed bed', x: 0, y: 0, width: 200, height: 100 },
            { id: 'b', type: 'text', text: 'Clay layer', x: 300, y: 0, width: 200, height: 100 }
        ],
        edges: [{ id: 'e', fromNode: 'a', toNode: 'b' }]
    }
    const forms = await canvasFormsOf({
        canvases: [beds],
        notes: [],
        siteNotes: [],
        options: {},
        readStored: () => Promise.resolve(JSON.stringify(stored)),
        readNote: () => Promise.resolve(''),
        markup
    })
    // The page of the canvas carries both.
    const page = forms.get('Beds.canvas')?.html ?? ''
    expect(page).toContain('aria-describedby=')
    expect(page).toContain('data-cv-ends=')
    const embed = forms.get('Beds.canvas')?.embed ?? ''
    const pages = new SitePages(
        [
            {
                vaultPath: 'Self.md',
                path: '/Self',
                markup: '<p><note-link data-link="Beds.canvas" data-embed="">Beds.canvas</note-link></p>',
                links: new Map(),
                files: new Map()
            }
        ],
        { canvasOf: () => ({ path: '/Beds.canvas', board: embed }) }
    )
    const html = pages.render('Self.md')
    expect(html).toContain('data-cv-embed')
    const root = { type: 'root' as const, children: fromHtml(html, { fragment: true }).children }
    expect(selectAll('[aria-describedby]', root as never)).toEqual([])
    expect(selectAll('[data-cv-ends],[data-cv-group],[data-cv-chip]', root as never)).toEqual([])
})
