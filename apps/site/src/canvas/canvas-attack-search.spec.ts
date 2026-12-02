import { describe, expect, test } from 'bun:test'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as pagefind from 'pagefind'
import type { ElementContent } from 'hast'
import { fromHtml } from 'hast-util-from-html'
import type { PublishedCanvas, PublishedNote } from '../content-store.ts'
import { markdownProcessor } from '../rendering/markup.ts'
import { titleIndexOf } from '../search/titles.ts'
import { recentListsOf } from '../recent.ts'
import { canvasFormsOf } from './canvas-pages.ts'

// The attack review of issue 173: what the full-text index reads of the page
// of a canvas, from a hostile stale store, at the seam of the page step
// (`canvasFormsOf()`); the title index and the recent lists. Invented names.

/** The text that the full-text index reads: the elements marked as body, without the ignored ones. */
function searchText(html: string): string {
    const texts: string[] = []
    const walk = (node: ElementContent, inBody: boolean): void => {
        if (node.type === 'text') {
            if (inBody) texts.push(node.value)
            return
        }
        if (node.type !== 'element' || node.properties['dataPagefindIgnore'] !== undefined) return
        const body = inBody || node.properties['dataPagefindBody'] !== undefined
        for (const child of node.children) walk(child, body)
    }
    for (const child of fromHtml(html, { fragment: true }).children) {
        if (child.type === 'element' || child.type === 'text') walk(child, false)
    }
    return texts.join(' ')
}

const renderer = await markdownProcessor().createRenderer({ syntaxHighlight: false })
const markup = async (text: string): Promise<string> => (await renderer.render(text)).code
const TIME = '2031-01-01T00:00:00Z'
const NODE = { x: 0, y: 0, width: 200, height: 100 }
const OPEN_SOURCE = '# Open note\n\nOpen sentence.\n\n## Open heading\n\nOpen block.\n'

const open: PublishedNote = {
    id: 'cccccccccccccccc',
    vaultPath: 'Garden/Open note.md',
    path: '/Garden/Open+note',
    file: '-/note/cccccccccccccccc.html',
    markdownFile: '-/md/cccccccccccccccc.md',
    aliases: [],
    formerPaths: [],
    title: 'Open note',
    firstPublished: TIME,
    lastPublished: TIME,
    links: [],
    attachments: []
}

function boardOf(vaultPath: string, title: string, id: string): PublishedCanvas {
    return {
        id,
        vaultPath,
        resolverPath: `${vaultPath}.md`,
        path: `/${vaultPath}`,
        file: `-/canvas/${id}.html`,
        markdownFile: `-/md/${id}.md`,
        formerPaths: [],
        title,
        firstPublished: TIME,
        lastPublished: TIME,
        links: [],
        attachments: []
    }
}

/** The page of `Beds.canvas` from a stored canvas, beside one published note. */
async function pageOf(stored: object): Promise<string> {
    const forms = await canvasFormsOf({
        canvases: [boardOf('Beds.canvas', 'Beds', 'dddddddddddddddd')],
        notes: [open],
        siteNotes: [
            {
                vaultPath: open.vaultPath,
                path: open.path,
                markup: await markup(OPEN_SOURCE),
                links: new Map(),
                files: new Map()
            }
        ],
        readStored: () => Promise.resolve(JSON.stringify(stored)),
        readNote: () => Promise.resolve(OPEN_SOURCE),
        markup
    })
    return forms.get('Beds.canvas')?.html ?? ''
}

const SECRETS = ['Secretfile', 'Secrethead', 'Secrettext', 'Secretlabel', 'secret-host']

describe('a hostile stale store reaches no index', () => {
    test('a withheld card that still carries file, text, label and url', async () => {
        const html = await pageOf({
            nodes: [
                {
                    ...NODE,
                    id: 'w',
                    type: 'withheld',
                    file: 'Private/Secretfile.md',
                    text: 'Secrettext',
                    label: 'Secretlabel',
                    url: 'https://secret-host.example/'
                }
            ],
            edges: []
        }).catch(() => '')
        for (const word of SECRETS) expect(searchText(html)).not.toContain(word)
    })

    test('a file card of a note that this build does not publish, with a heading', async () => {
        const html = await pageOf({
            nodes: [
                {
                    ...NODE,
                    id: 'f',
                    type: 'file',
                    file: 'Private/Secretfile.md',
                    subpath: '#Secrethead'
                },
                { ...NODE, id: 'g', type: 'file', file: 'Private/Secretfile.md', y: 200 },
                { ...NODE, id: 'i', type: 'file', file: 'Private/Secretfile.png', y: 400 }
            ],
            edges: [{ id: 'e', fromNode: 'f', toNode: 'g' }]
        })
        expect(html).not.toContain('Secret')
        for (const word of SECRETS) expect(searchText(html)).not.toContain(word)
    })

    test('a link card with a withheld address', async () => {
        const html = await pageOf({
            nodes: [
                {
                    ...NODE,
                    id: 'l',
                    type: 'link',
                    url: 'http://user@secret-host.example/x?a=Secrettext'
                },
                { ...NODE, id: 'm', type: 'link', url: 'HTTPS://secret-host.example/' }
            ],
            edges: []
        }).catch(() => '')
        expect(searchText(html)).not.toContain('secret-host')
        expect(searchText(html)).not.toContain('Secrettext')
    })

    test('the text of a published note on a card is not read, only its name', async () => {
        const html = await pageOf({
            nodes: [
                { ...NODE, id: 'f', type: 'file', file: open.vaultPath },
                {
                    ...NODE,
                    id: 'h',
                    type: 'file',
                    file: open.vaultPath,
                    subpath: '#Open heading',
                    y: 200
                },
                {
                    ...NODE,
                    id: 't',
                    type: 'text',
                    text: 'Own words\n\n![[Garden/Open note]]',
                    y: 400
                }
            ],
            edges: []
        })
        const text = searchText(html)
        expect(text).not.toContain('Open sentence')
        expect(text).not.toContain('Open block')
        expect(text.match(/Own words/gu)).toHaveLength(1)
    })
})

describe('a link in a text card to a note that is not published', () => {
    const body = (text: string): Promise<string> =>
        pageOf({ nodes: [{ ...NODE, id: 't', type: 'text', text }], edges: [] })

    test('the written text of the link is indexed, never the path', async () => {
        const text = searchText(await body('See [[Private/Secretplan|the plan]] now'))
        expect(text).toContain('the plan')
        expect(text).not.toContain('Private')
        expect(text).not.toContain('Secretplan')
    })

    test('a bare link shows the typed name, as on a note page', async () => {
        const text = searchText(await body('See [[Secretplan]] now'))
        expect(text).toContain('Secretplan')
        expect(text).not.toContain('Private')
    })

    test('a bare link with a folder and an embed show the typed text, as a note page does', async () => {
        const text = searchText(
            await body('[[Private/Secretplan]] ![[Private/Secretplan]] ![[Secretplan#Heading]]')
        )
        expect(text).toContain('Private/Secretplan')
        expect(text).toContain('Secretplan > Heading')
    })
})

describe('the title index and the recent lists', () => {
    test('a canvas and a note with the same title, two canvases with the same name', () => {
        const index = titleIndexOf([
            { path: '/Garden/Plan', title: 'Plan', aliases: [], type: 'Note' },
            { path: '/A/Plan.canvas', title: 'Plan', aliases: [], type: 'Canvas' },
            { path: '/B/Plan.canvas', title: 'Plan', aliases: [], type: 'Canvas' }
        ])
        const rows = [...index.parts.values()].flat()
        const paths = rows.map((row) => row[1])
        expect(new Set(paths)).toEqual(
            new Set(['/Garden/Plan', '/A/Plan.canvas', '/B/Plan.canvas'])
        )
        for (const row of rows.filter((item) => item[1].endsWith('.canvas'))) {
            expect(row[2]).toBe('Canvas')
        }
    })

    test('the count word follows the canvases that the list shows, not those it cuts', () => {
        const dated = (day: number): string => `2031-02-${String(day).padStart(2, '0')}T00:00:00Z`
        const notes = Array.from({ length: 1001 }, (_, at) => ({
            note: {
                vaultPath: `N${String(at)}.md`,
                path: `/N${String(at)}`,
                title: `N${String(at)}`
            },
            firstPublished: dated(1 + (at % 20)),
            lastPublished: dated(1 + (at % 20)),
            created: undefined,
            updated: undefined
        }))
        const canvas = {
            note: {
                vaultPath: 'Old.canvas',
                path: '/Old.canvas',
                title: 'Old',
                canvas: true as const
            },
            firstPublished: '2031-01-01T00:00:00Z',
            lastPublished: '2031-01-01T00:00:00Z',
            created: undefined,
            updated: undefined
        }
        const added = recentListsOf([...notes, canvas], {
            importRun: undefined,
            labels: new Map()
        }).find((list) => list.key === 'added')
        const titles = added?.pages.flatMap((page) => page.notes.map((note) => note.title))
        expect(titles).not.toContain('Old')
        expect(added?.countedAs).toBeUndefined()
        expect(added?.pages[0]?.description).toContain('notes of')
    })

    test('a canvas in a recent list has the dates of its runs and the canvas flag', () => {
        const lists = recentListsOf(
            [
                {
                    note: {
                        vaultPath: 'A/Plan.canvas',
                        path: '/A/Plan.canvas',
                        title: 'Plan',
                        canvas: true
                    },
                    firstPublished: TIME,
                    lastPublished: TIME,
                    created: '1999-01-01',
                    updated: '1999-01-02'
                }
            ],
            { importRun: TIME, labels: new Map() }
        )
        const added = lists.find((list) => list.key === 'added')
        const note = added?.pages[0]?.notes[0]
        expect(note?.canvas).toBe(true)
        expect(note?.date?.datetime).not.toContain('1999')
    })
})

describe('the Pagefind record of the page of a canvas', () => {
    test('the result image is an image of the page, and no alt or text of the board is read', async () => {
        const forms = await canvasFormsOf({
            canvases: [boardOf('Beds.canvas', 'Beds', 'dddddddddddddddd')],
            notes: [open],
            siteNotes: [
                {
                    vaultPath: open.vaultPath,
                    path: open.path,
                    markup: '<p>Open sentence</p>',
                    links: new Map(),
                    files: new Map()
                }
            ],
            readStored: () =>
                Promise.resolve(
                    JSON.stringify({
                        nodes: [
                            { ...NODE, id: 'f', type: 'file', file: open.vaultPath },
                            { ...NODE, id: 't', type: 'text', text: 'Own words', y: 200 }
                        ],
                        edges: []
                    })
                ),
            readNote: () => Promise.resolve(OPEN_SOURCE),
            markup: () =>
                Promise.resolve('<p>Open sentence</p><img src="/note-image.png" alt="Noteimage">')
        })
        const html = `<!doctype html><html lang="en"><head><title>Beds</title></head><body><main>
<h1 data-pagefind-body data-pagefind-meta="title:Beds">Beds</h1>
<div data-canvas data-pagefind-meta="type:Canvas">${forms.get('Beds.canvas')?.html ?? ''}</div>
</main></body></html>`
        const output = await mkdtemp(join(tmpdir(), 'canvas-pagefind-'))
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
            const record = JSON.parse(
                new TextDecoder()
                    .decode(Bun.gunzipSync(bytes.slice(start)))
                    .replace(/^pagefind_dcd/u, '')
            ) as { content: string; meta: Record<string, string> }
            // Pagefind takes the first image of the page, also one inside an ignored
            // element: it can only be an image that the page shows (here the image of
            // the published note of a card), never one that the page does not hold.
            const images = html
                .split('<img')
                .slice(1)
                .map((part) => /src="([^"]*)"/u.exec(part)?.[1])
            expect(images).toContain(record.meta['image'])
            expect(record.meta['title']).toBe('Beds')
            expect(record.content).not.toContain('Noteimage')
            expect(record.content.match(/Open sentence/gu)).toHaveLength(1)
        } finally {
            await rm(output, { recursive: true, force: true })
        }
    })
})
