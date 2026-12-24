import { afterEach, describe, expect, setSystemTime, test } from 'bun:test'
import { SITE_ORIGIN } from '@dsebastien-website/resolver'
import { jsonCanvasFindings } from '@dsebastien-website/testing'
import type { PublishedCanvas, PublishedNote } from '../content-store.ts'
import { markdownProcessor } from '../rendering/markup.ts'
import {
    canvasFileName,
    canvasFormsOf,
    type CanvasBuild,
    type CanvasForms
} from './canvas-pages.ts'

// The file of a canvas to download (issue 189, decisions of the author of
// 2026-12-10), at the seam of the build: the same step makes the page, the
// Markdown form and the file from the shown canvas. Invented names only.

const renderer = await markdownProcessor().createRenderer({ syntaxHighlight: false })
const markup = async (text: string): Promise<string> => (await renderer.render(text)).code

const TIME = '2031-01-01T00:00:00Z'
const NODE = { x: 0, y: 0, width: 200, height: 100 }
const KEY = 'ab'.repeat(32)
const SOURCE = '# Compost\n\nTurn the heap.\n\n## Layers\n\nGreen, then brown.\n'
const SECRET_SOURCE = '# Hidden title\n\nSECRETBODY text\n\n## SECRETHEAD\n\nmore\n'

function note(vaultPath: string, id: string): PublishedNote {
    return {
        id,
        vaultPath,
        path: `/${vaultPath.slice(0, -3).replaceAll(' ', '+')}`,
        file: `-/note/${id}.html`,
        markdownFile: `-/md/${id}.md`,
        aliases: [],
        formerPaths: [],
        title: (vaultPath.split('/').at(-1) ?? '').slice(0, -3),
        firstPublished: TIME,
        lastPublished: TIME,
        links: [],
        attachments: []
    }
}

function canvas(vaultPath: string, id: string): PublishedCanvas {
    return {
        id,
        vaultPath,
        resolverPath: `${vaultPath}.md`,
        path: `/${vaultPath.replaceAll(' ', '+')}`,
        file: `-/canvas/${id}.html`,
        markdownFile: `-/md/${id}.md`,
        formerPaths: [],
        title: (vaultPath.split('/').at(-1) ?? '').slice(0, -'.canvas'.length),
        firstPublished: TIME,
        lastPublished: TIME,
        links: [],
        attachments: [
            { link: 'Garden/plan (1).png', key: KEY, url: `/-/a/${KEY}.png`, name: 'plan (1).png' }
        ]
    }
}

/** The forms of the canvas `Beds.canvas` of these nodes and edges, with the published note `Garden/Compost.md` and the canvas `Plans/Other board.canvas`. */
async function formsOf(nodes: object[], edges: object[] = []): Promise<CanvasForms> {
    const compost = note('Garden/Compost.md', 'cccccccccccccccc')
    const own = { ...canvas('Beds.canvas', 'dddddddddddddddd') }
    const other = canvas('Plans/Other board.canvas', 'eeeeeeeeeeeeeeee')
    const stored = new Map<string, string>([
        [own.vaultPath, JSON.stringify({ edges, nodes })],
        [other.vaultPath, JSON.stringify({ edges: [], nodes: [] })]
    ])
    const build: CanvasBuild = {
        canvases: [own, other],
        notes: [compost],
        siteNotes: [
            {
                vaultPath: compost.vaultPath,
                path: compost.path,
                markup: await markup(SOURCE),
                links: new Map(),
                files: new Map()
            }
        ],
        readStored: (path) => Promise.resolve(stored.get(path) ?? ''),
        readNote: (path) => Promise.resolve(path === compost.vaultPath ? SOURCE : SECRET_SOURCE),
        markup
    }
    const forms = (await canvasFormsOf(build)).get(own.vaultPath)
    if (forms === undefined) throw new Error('no forms')
    return forms
}

/** The file of the canvas of `formsOf()`. */
async function fileOf(nodes: object[], edges: object[] = []): Promise<string> {
    return (await formsOf(nodes, edges)).file
}

/** The file is JSON Canvas 1.0, with no withheld card and no file card: every card is shown. */
function expectJsonCanvas(text: string): void {
    expect(jsonCanvasFindings(text)).toEqual([])
    for (const node of (JSON.parse(text) as { nodes: { type: string }[] }).nodes) {
        expect(['text', 'link', 'group']).toContain(node.type)
    }
}

// Issue 289, R198: a canvas that did not change is not uploaded again on a new day.
describe('a canvas built on two days', () => {
    afterEach(() => {
        setSystemTime()
    })

    test('has the same page, the same file and the same file name', async () => {
        const buildOn = async (day: string): Promise<CanvasForms & { name: string }> => {
            setSystemTime(new Date(day))
            const forms = await formsOf([
                { ...NODE, id: 't', type: 'text', text: 'Sow **beans**' },
                { ...NODE, id: 'n', type: 'file', file: 'Garden/Compost.md', y: 200 }
            ])
            const own = canvas('Beds.canvas', 'dddddddddddddddd')
            return { ...forms, name: canvasFileName(own, 'notes.example') }
        }
        const first = await buildOn('2031-05-01T10:00:00Z')
        expect(first.name).toBe('Beds (notes.example 2031-01-01).canvas')
        expect(await buildOn('2032-06-02T10:00:00Z')).toEqual(first)
    })

    test('has a file name with no day when its last change is not known', () => {
        const own = { ...canvas('Beds.canvas', 'dddddddddddddddd'), lastPublished: '' }
        expect(canvasFileName(own, 'notes.example')).toBe('Beds (notes.example).canvas')
    })
})

describe('the file of a canvas', () => {
    test('is JSON Canvas 1.0 with tabs, its nodes and its edges in the order of the canvas', async () => {
        const text = await fileOf(
            [
                {
                    id: 'g',
                    type: 'group',
                    label: 'North',
                    color: '4',
                    x: -20,
                    y: -20,
                    width: 700,
                    height: 400
                },
                { ...NODE, id: 't', type: 'text', text: 'Sow **beans**', color: '#ff8800' },
                { ...NODE, id: 'l', type: 'link', url: 'https://example.org/beans', y: 200 }
            ],
            [
                {
                    id: 'e',
                    fromNode: 't',
                    toNode: 'l',
                    label: 'see',
                    toEnd: 'none',
                    fromSide: 'bottom',
                    color: '2'
                }
            ]
        )
        expectJsonCanvas(text)
        expect(text).toEndWith('}\n')
        expect(JSON.parse(text)).toEqual({
            nodes: [
                {
                    id: 'g',
                    type: 'group',
                    label: 'North',
                    x: -20,
                    y: -20,
                    width: 700,
                    height: 400,
                    color: '4'
                },
                {
                    id: 't',
                    type: 'text',
                    text: 'Sow **beans**',
                    ...NODE,
                    color: '#ff8800'
                },
                { id: 'l', type: 'link', url: 'https://example.org/beans', ...NODE, y: 200 }
            ],
            edges: [
                {
                    id: 'e',
                    fromNode: 't',
                    fromSide: 'bottom',
                    toNode: 'l',
                    toEnd: 'none',
                    color: '2',
                    label: 'see'
                }
            ]
        })
        expect(text).toStartWith('{\n\t"nodes": [\n\t\t{\n\t\t\t"id": "g",\n\t\t\t"type": "group",')
    })

    test('a card of a published note, of a published canvas or of an attachment is a link card to its address', async () => {
        const nodes = JSON.parse(
            await fileOf([
                { ...NODE, id: 'n', type: 'file', file: 'Garden/Compost.md' },
                {
                    ...NODE,
                    id: 'h',
                    type: 'file',
                    file: 'Garden/Compost.md',
                    subpath: '#Layers',
                    y: 200
                },
                { ...NODE, id: 'o', type: 'file', file: 'Plans/Other board.canvas', y: 400 },
                { ...NODE, id: 'i', type: 'file', file: 'Garden/plan (1).png', y: 600 }
            ])
        ) as { nodes: { id: string; type: string; url: string }[] }
        expect(nodes.nodes.map((node) => [node.id, node.type, node.url])).toEqual([
            ['n', 'link', `${SITE_ORIGIN}/Garden/Compost`],
            ['h', 'link', `${SITE_ORIGIN}/Garden/Compost`],
            ['o', 'link', `${SITE_ORIGIN}/Plans/Other+board.canvas`],
            ['i', 'link', `${SITE_ORIGIN}/-/a/${KEY}.png`]
        ])
    })

    test('a group keeps the image that the page shows, as its address on the site', async () => {
        const file = JSON.parse(
            await fileOf([
                {
                    id: 'g',
                    type: 'group',
                    background: 'Garden/plan (1).png',
                    backgroundStyle: 'ratio',
                    ...NODE
                },
                { id: 'h', type: 'group', background: 'Garden/secret.png', ...NODE, y: 300 }
            ])
        ) as { nodes: Record<string, unknown>[] }
        expect(file.nodes[0]).toMatchObject({
            background: `${SITE_ORIGIN}/-/a/${KEY}.png`,
            backgroundStyle: 'ratio'
        })
        expect(file.nodes[1]).toEqual({ id: 'h', type: 'group', ...NODE, y: 300 })
    })

    test('a text card is as it is written, and the build adds no path to its links', async () => {
        const text = 'See [[Secret|the plan]] and [x](Secret.md)'
        const file = await fileOf([{ ...NODE, id: 't', type: 'text', text }])
        expect(JSON.parse(file)).toMatchObject({ nodes: [{ text }] })
        expect(file).not.toContain('Garden/Secret')
    })
})

describe('a stale store: the cleaned canvas names a note that this build does not publish', () => {
    const LEAKS = [
        'Garden/Secret',
        'Secret.md',
        'Secret+',
        'SECRETBODY',
        'SECRETHEAD',
        'Hidden title',
        'secret.png',
        'obsidian:',
        'user:',
        'example.org'
    ]

    test('its card is left out with its edges, and the file holds no trace of it', async () => {
        const file = await fileOf(
            [
                { ...NODE, id: 'a', type: 'text', text: 'Before' },
                {
                    ...NODE,
                    id: 'w',
                    type: 'file',
                    file: 'Garden/Secret.md',
                    subpath: '#SECRETHEAD',
                    x: 400
                },
                { ...NODE, id: 'm', type: 'file', file: 'Garden/secret.png', x: 800 },
                {
                    ...NODE,
                    id: 'l',
                    type: 'link',
                    url: 'obsidian://open?file=Garden/Secret.md',
                    y: 300
                },
                { ...NODE, id: 'u', type: 'link', url: 'https://user:Secret@example.org/', y: 600 },
                // A text card whose one line is an embed that cannot show is a chip (issue 175).
                { ...NODE, id: 'x', type: 'text', text: '![[Garden/Secret.md]]', y: 900 },
                { ...NODE, id: 'b', type: 'text', text: 'After', y: 1200 }
            ],
            [
                { id: 'e1', fromNode: 'a', toNode: 'w', label: 'feeds' },
                { id: 'e2', fromNode: 'w', toNode: 'l' },
                { id: 'e3', fromNode: 'u', toNode: 'a' },
                { id: 'e4', fromNode: 'x', toNode: 'b' },
                { id: 'e5', fromNode: 'a', toNode: 'b', label: 'kept' }
            ]
        )
        expectJsonCanvas(file)
        for (const leak of LEAKS) expect(file).not.toContain(leak)
        const read = JSON.parse(file) as { nodes: { id: string }[]; edges: { id: string }[] }
        expect(read.nodes.map((node) => node.id)).toEqual(['a', 'b'])
        expect(read.edges.map((edge) => edge.id)).toEqual(['e5'])
        for (const gone of ['e1', 'e2', 'e3', 'e4', 'feeds']) {
            expect(file).not.toContain(gone)
        }
    })
})
