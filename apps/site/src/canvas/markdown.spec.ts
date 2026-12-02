import { describe, expect, test } from 'bun:test'
import type { Link } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { visit } from 'unist-util-visit'
import { resolve, SITE_ORIGIN, type ResolverMap } from '@dsebastien-website/resolver'
import type { PublishedCanvas, PublishedNote } from '../content-store.ts'
import { markdownProcessor } from '../rendering/markup.ts'
import type { SiteNote } from '../rendering/page.ts'
import { resolverMapFor } from '../site-files.ts'
import { canvasFormsOf, type CanvasBuild } from './canvas-pages.ts'

// The Markdown form of a canvas (issue 172, D17, business rule 18), at the
// seam of the build: the same step makes the page and the Markdown from the
// shown canvas. Invented names only.

const renderer = await markdownProcessor().createRenderer({ syntaxHighlight: false })
const markup = async (text: string): Promise<string> => (await renderer.render(text)).code

const TIME = '2031-01-01T00:00:00Z'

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
        attachments: []
    }
}

const COMPOST_SOURCE = '# Compost\n\nTurn the heap.\n\n## Layers\n\nGreen, then brown.\n'
const SECRET_SOURCE = '# Hidden title\n\nSECRETBODY text\n\n## SECRETHEAD\n\nmore\n'
const NODE = { x: 0, y: 0, width: 200, height: 100 }

async function formsOf(
    nodes: object[],
    options: {
        edges?: object[]
        path?: string
        attachments?: PublishedCanvas['attachments']
        links?: PublishedCanvas['links']
        extraCanvases?: { canvas: PublishedCanvas; stored: object }[]
    } = {}
): Promise<{ html: string; markdown: string }> {
    const compost = note('Garden/Compost.md', 'cccccccccccccccc')
    const siteNotes: SiteNote[] = [
        {
            vaultPath: compost.vaultPath,
            path: compost.path,
            markup: await markup(COMPOST_SOURCE),
            links: new Map(),
            files: new Map()
        }
    ]
    const own = {
        ...canvas(options.path ?? 'Beds.canvas', 'dddddddddddddddd'),
        attachments: options.attachments ?? [],
        links: options.links ?? []
    }
    const stored = new Map<string, string>([
        [own.vaultPath, JSON.stringify({ edges: options.edges ?? [], nodes })]
    ])
    for (const extra of options.extraCanvases ?? []) {
        stored.set(extra.canvas.vaultPath, JSON.stringify(extra.stored))
    }
    const build: CanvasBuild = {
        canvases: [own, ...(options.extraCanvases ?? []).map((extra) => extra.canvas)],
        notes: [compost],
        siteNotes,
        readStored: (path) => Promise.resolve(stored.get(path) ?? ''),
        readNote: (path) =>
            Promise.resolve(path === compost.vaultPath ? COMPOST_SOURCE : SECRET_SOURCE),
        markup
    }
    const forms = (await canvasFormsOf(build)).get(own.vaultPath)
    if (forms === undefined) throw new Error('no forms')
    return forms
}

const PAGE = `${SITE_ORIGIN}/Beds.canvas`
const HEAD = `# Beds\n\n> A canvas of Sébastien’s Notes: its cards in the reading order, each group as a heading, then its edges. Its page: ${PAGE}\n\n`

describe('the Markdown form of a canvas', () => {
    test('is the example of the canonical form', async () => {
        const { markdown } = await formsOf(
            [
                { id: 'g', type: 'group', label: 'North', x: -20, y: -20, width: 700, height: 400 },
                { ...NODE, id: 't', type: 'text', text: 'Sow **beans**' },
                { ...NODE, id: 'c', type: 'file', file: 'Garden/Compost.md', y: 120 },
                { ...NODE, id: 'w', type: 'file', file: 'Garden/Secret.md', y: 240 }
            ],
            {
                edges: [
                    { id: 'e1', fromNode: 't', toNode: 'c', label: 'feeds' },
                    { id: 'e2', fromNode: 'c', toNode: 'w' }
                ]
            }
        )
        expect(markdown).toBe(
            `${HEAD}## North\n\nSow **beans**\n\n[Compost](${SITE_ORIGIN}/Garden/Compost)\n\nNot published\n\n## Edges\n\n- Sow beans -> Compost: feeds\n- Compost -> Not published\n`
        )
    })

    test('a canvas with no node and no edge is its title alone', async () => {
        expect((await formsOf([])).markdown).toBe(HEAD.slice(0, -1))
    })

    test('the arrow of an edge follows its ends', async () => {
        const { markdown } = await formsOf(
            [
                { ...NODE, id: 'a', type: 'text', text: 'One' },
                { ...NODE, id: 'b', type: 'text', text: 'Two', y: 200 }
            ],
            {
                edges: [
                    { id: '1', fromNode: 'a', toNode: 'b' },
                    { id: '2', fromNode: 'a', toNode: 'b', fromEnd: 'arrow' },
                    { id: '3', fromNode: 'a', toNode: 'b', fromEnd: 'arrow', toEnd: 'none' },
                    { id: '4', fromNode: 'a', toNode: 'b', toEnd: 'none', label: 'with\n  care' }
                ]
            }
        )
        expect(markdown).toEndWith(
            '## Edges\n\n- One -> Two\n- One <-> Two\n- One <- Two\n- One -- Two: with care\n'
        )
    })

    test('the name of a card in an edge line: long, empty, untitled, a group with no label', async () => {
        const long = `${'word '.repeat(30)}end`
        const { markdown } = await formsOf(
            [
                { ...NODE, id: 'long', type: 'text', text: `## ${long}\n\nmore` },
                { ...NODE, id: 'empty', type: 'text', text: '  ', y: 200 },
                { ...NODE, id: 'rule', type: 'text', text: '***', y: 400 },
                { id: 'g', type: 'group', x: 1000, y: 0, width: 50, height: 50 },
                { ...NODE, id: 'lone', type: 'text', text: '', y: 600 }
            ],
            {
                edges: [
                    { id: '1', fromNode: 'long', toNode: 'empty' },
                    { id: '2', fromNode: 'rule', toNode: 'g' }
                ]
            }
        )
        const cut = `${long.slice(0, 79)}…`
        expect(markdown).toContain(`- ${cut} -> An empty card\n`)
        expect(markdown).toContain('- An untitled card -> An untitled card\n')
        // The empty card that an edge names is in the list, the other one is not.
        expect(markdown.match(/^An empty card$/gmu)).toHaveLength(1)
    })

    test('a text card is as it is written, and the build adds no path to its links', async () => {
        const text = 'See [[Secret|the plan]] and ![[Secret]] and [x](Secret.md)'
        const { markdown } = await formsOf(
            [{ ...NODE, id: 't', type: 'text', text: `\n${text}\n\n` }],
            {
                // A stale link of the entry: the build does not publish its note.
                links: [{ link: 'Secret', path: 'Garden/Secret.md' }]
            }
        )
        expect(markdown).toContain(`\n\n${text}\n`)
        expect(markdown).not.toContain('Garden/Secret')
        expect(markdown).not.toContain('Garden+Secret')
    })

    test('a card of a heading, of another canvas, of an attachment and a link card', async () => {
        const other = canvas('Plans/Other board.canvas', 'eeeeeeeeeeeeeeee')
        const key = 'ab'.repeat(32)
        const { markdown } = await formsOf(
            [
                { ...NODE, id: 'h', type: 'file', file: 'Garden/Compost.md', subpath: '#Layers' },
                { ...NODE, id: 'o', type: 'file', file: other.vaultPath, y: 200 },
                { ...NODE, id: 'i', type: 'file', file: 'Garden/plan (1).png', y: 400 },
                { ...NODE, id: 'l', type: 'link', url: 'https://example.org/a<b>(c', y: 600 }
            ],
            {
                attachments: [
                    {
                        link: 'Garden/plan (1).png',
                        key,
                        url: `/-/a/${key}.png`,
                        name: 'plan (1).png'
                    }
                ],
                extraCanvases: [
                    {
                        canvas: other,
                        stored: {
                            edges: [],
                            nodes: [{ ...NODE, id: 'z', type: 'text', text: 'OTHERCARDTEXT' }]
                        }
                    }
                ]
            }
        )
        expect(markdown).toContain(`[Compost > Layers](${SITE_ORIGIN}/Garden/Compost#layers)\n`)
        expect(markdown).toContain(`[Other board](${SITE_ORIGIN}/Plans/Other+board.canvas)\n`)
        expect(markdown).toContain(`[plan (1).png](${SITE_ORIGIN}/-/a/${key}.png)\n`)
        expect(markdown).toContain('[example.org](<https://example.org/a%3Cb%3E(c>)\n')
        expect(markdown).not.toContain('OTHERCARDTEXT')
    })

    test('a name, a label and a heading never make a link or a code span', async () => {
        const { markdown } = await formsOf(
            [
                {
                    id: 'g',
                    type: 'group',
                    label: '[a](b) `c`\nd',
                    x: -20,
                    y: -20,
                    width: 9,
                    height: 9
                },
                { ...NODE, id: 't', type: 'text', text: 'x' }
            ],
            { edges: [{ id: 'e', fromNode: 't', toNode: 'g', label: '<i>[l](m)' }] }
        )
        expect(markdown).toContain('## \\[a\\](b) \\`c\\` d\n')
        expect(markdown).toContain('- x -> \\[a\\](b) \\`c\\` d: \\<i>\\[l\\](m)\n')
    })
})

describe('a stale store: the cleaned canvas names a note that this build does not publish', () => {
    const LEAKS = [
        'Garden/Secret',
        'Secret.md',
        'Secret+',
        'SECRETBODY',
        'SECRETHEAD',
        'Hidden title'
    ]

    test('the Markdown form holds no path, no name, no heading, no title, no text and no address of it', async () => {
        const forms = await formsOf(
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
                {
                    ...NODE,
                    id: 'l',
                    type: 'link',
                    url: 'obsidian://open?file=Garden/Secret.md',
                    y: 300
                },
                { ...NODE, id: 'u', type: 'link', url: 'https://user:Secret@example.org/', y: 600 }
            ],
            {
                edges: [
                    { id: 'e1', fromNode: 'a', toNode: 'w', label: 'feeds' },
                    { id: 'e2', fromNode: 'w', toNode: 'l' },
                    { id: 'e3', fromNode: 'u', toNode: 'a' }
                ]
            }
        )
        for (const leak of [...LEAKS, 'obsidian:', 'user:', 'example.org']) {
            expect(forms.markdown).not.toContain(leak)
            expect(forms.html).not.toContain(leak)
        }
        expect(forms.markdown).toContain(
            '- Before -> Not published: feeds\n- Not published -> Not published\n- Not published -> Before\n'
        )
    })
})

describe('the Markdown address of a canvas and of a note named X.canvas.md', () => {
    const mapOf = (notes: PublishedNote[], canvases: PublishedCanvas[]): ResolverMap =>
        JSON.parse(
            JSON.stringify(
                resolverMapFor(notes, [], [], [], [], { published: canvases, removed: [] })
            )
        ) as ResolverMap

    test('a canvas alone has its Markdown form at /-/md/<path>.canvas.md', () => {
        const map = mapOf([], [canvas('Garden/Plan.canvas', 'bbbbbbbbbbbbbbbb')])
        expect(resolve('/-/md/Garden/Plan.canvas.md', map)).toEqual({
            kind: 'file',
            file: '-/md/bbbbbbbbbbbbbbbb.md',
            type: 'markdown'
        })
    })

    test('a note named X.canvas.md keeps its Markdown path: the canvas X.canvas has none', () => {
        const map = mapOf(
            [note('Garden/Plan.canvas.md', 'aaaaaaaaaaaaaaaa')],
            [canvas('Garden/Plan.canvas', 'bbbbbbbbbbbbbbbb')]
        )
        expect(resolve('/-/md/Garden/Plan.canvas.md', map)).toEqual({
            kind: 'file',
            file: '-/md/aaaaaaaaaaaaaaaa.md',
            type: 'markdown'
        })
        expect(JSON.stringify(map)).not.toContain('bbbbbbbbbbbbbbbb')
    })
})

describe('the address of a link card, read back as Markdown', () => {
    const linksOf = (markdown: string): { url: string; text: string }[] => {
        const found: { url: string; text: string }[] = []
        visit(unified().use(remarkParse).parse(markdown), 'link', (node: Link) => {
            found.push({
                url: node.url,
                text: node.children.map((child) => ('value' in child ? child.value : '')).join('')
            })
        })
        return found
    }
    const encoded = (url: string): string =>
        url
            .replaceAll('<', '%3C')
            .replaceAll('>', '%3E')
            .replace(/\s/gu, (sign) => encodeURIComponent(sign))

    test.each([
        'https://x.example/a\\(b)',
        'https://x.example/a(b',
        'https://x.example/a)b',
        'https://x.example/a\\b\\',
        'https://x.example/a\\>b',
        'https://x.example/a>b<c',
        'https://x.example/a]b[c`d',
        'https://x.example/a\u00a0b',
        'https://x.example/a\u2028b\u2029c',
        'https://x.example/a\u3000b\ufeff',
        'https://[x\\(y)'
    ])('%j is one link with its address, and the edge line holds no link', async (url) => {
        const { markdown } = await formsOf(
            [
                { ...NODE, id: 'l', type: 'link', url },
                { ...NODE, id: 't', type: 'text', text: 'Seeds', y: 200 }
            ],
            { edges: [{ id: 'e', fromNode: 'l', toNode: 't', label: 'see' }] }
        )
        const links = linksOf(markdown).filter((link) => !link.url.startsWith(SITE_ORIGIN))
        expect(links).toHaveLength(1)
        expect(links[0]?.url).toBe(encoded(url))
        const edges = markdown.slice(markdown.indexOf('## Edges'))
        expect(linksOf(edges)).toEqual([])
        expect(edges).toEndWith(' -> Seeds: see\n')
    })
})
