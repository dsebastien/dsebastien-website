import { describe, expect, test } from 'bun:test'
import { resolve, type ResolverMap } from '@dsebastien-website/resolver'
import type { PublishedCanvas, PublishedNote } from '../content-store.ts'
import { resolverMapFor } from '../site-files.ts'

// The attack review of issue 165: the resolver map with a note and a canvas
// that read as the same note (`X.canvas.md`), and the strict read of a stale
// or hostile store. Invented names only.

function note(vaultPath: string, id: string): PublishedNote {
    return {
        id,
        vaultPath,
        path: `/${vaultPath.slice(0, -3).replaceAll(' ', '+')}`,
        file: `-/note/${id}.html`,
        markdownFile: `-/md/${id}.md`,
        aliases: [],
        formerPaths: [],
        title: 'T',
        firstPublished: '2031-01-01T00:00:00Z',
        lastPublished: '2031-01-01T00:00:00Z',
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
        title: 'T',
        firstPublished: '2031-01-01T00:00:00Z',
        lastPublished: '2031-01-01T00:00:00Z',
        links: [],
        attachments: []
    }
}

describe('a note and a canvas that read as the same note', () => {
    test('the note named X.canvas.md keeps its address (the note wins, issue 165 point 7)', () => {
        const map = JSON.parse(
            JSON.stringify(
                resolverMapFor(
                    [note('Garden/Plan.canvas.md', 'aaaaaaaaaaaaaaaa')],
                    [],
                    [],
                    [],
                    [],
                    { published: [canvas('Garden/Plan.canvas', 'bbbbbbbbbbbbbbbb')], removed: [] }
                )
            )
        ) as ResolverMap
        const answer = resolve('/Garden/Plan.canvas', map)
        expect(JSON.stringify(answer)).toContain('-/note/aaaaaaaaaaaaaaaa.html')
        expect(JSON.stringify(answer)).not.toContain('-/canvas/')
    })
})

// ---- The build of the page of a canvas on a stale or hostile store ----

import { canvasPagesOf, type CanvasBuild } from './canvas-pages.ts'
import { markdownProcessor } from '../rendering/markup.ts'
import type { SiteNote } from '../rendering/page.ts'

const renderer = await markdownProcessor().createRenderer({ syntaxHighlight: false })
const markup = async (text: string): Promise<string> => (await renderer.render(text)).code

const PUBLISHED_SOURCE = [
    '---',
    'secretprop: PROPLEAK',
    '---',
    '# Pub title',
    '',
    'Intro of the published note.',
    '',
    '## Open section',
    '',
    'Open section text.',
    '',
    '## Other section',
    '',
    'Other section text.',
    ''
].join('\n')

const SECRET_SOURCE = '# Hidden title\n\nSECRETBODY text\n\n## SECRETHEAD\n\nmore\n'

const NODE = { x: 0, y: 0, width: 200, height: 100 }

async function pageOf(
    nodes: object[],
    options: {
        edges?: object[]
        attachments?: PublishedCanvas['attachments']
        links?: PublishedCanvas['links']
        extraCanvases?: { canvas: PublishedCanvas; stored: object }[]
    } = {}
): Promise<string> {
    const pub = note('Garden/Pub.md', 'cccccccccccccccc')
    const siteNotes: SiteNote[] = [
        {
            vaultPath: pub.vaultPath,
            path: pub.path,
            markup: await markup(PUBLISHED_SOURCE.replace(/^---[\s\S]*?---\n/u, '')),
            links: new Map(),
            files: new Map()
        }
    ]
    const own = {
        ...canvas('Garden/Board.canvas', 'dddddddddddddddd'),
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
        notes: [pub],
        siteNotes,
        readStored: (path) => Promise.resolve(stored.get(path) ?? ''),
        readNote: (path) =>
            Promise.resolve(path === pub.vaultPath ? PUBLISHED_SOURCE : SECRET_SOURCE),
        markup
    }
    return (await canvasPagesOf(build)).get(own.vaultPath) ?? ''
}

const LEAKS = ['SECRETBODY', 'SECRETHEAD', 'Hidden title', 'Garden/Secret', 'Secret.md', 'PROPLEAK']

describe('a file card that the manifest of this build does not have', () => {
    test.each([
        'Garden/Secret.md',
        'garden/pub.md',
        'Garden/Pub.MD',
        'Garden/Pub.md ',
        'Garden/./Pub.md',
        '../Garden/Pub.md',
        '/Garden/Pub.md',
        // `\P` was no escape: the value is the text without it.
        'GardenPub.md',
        'Garden\\Pub.md',
        'Garden\\..\\Garden\\Pub.md',
        'Garden/Pub.md\u0000',
        'https://example.org/Garden/Pub.md',
        'Garden/Pub',
        'Garden/Secret.md',
        'Garden/P\u0075b.md'.normalize('NFD') + '\u0301'
    ])('%j is a quiet chip with nothing of the card', async (file) => {
        const html = await pageOf([
            { ...NODE, id: 'a', type: 'file', file, subpath: '#SECRETHEAD', color: '3' }
        ])
        for (const leak of LEAKS) expect(html).not.toContain(leak)
        expect(html).not.toContain('Pub title')
        expect(html).not.toContain(file.trim() === '' ? 'x' : file)
        expect(html).toContain('Not published')
    })

    test('a decomposed form of a name that is published is no match', async () => {
        const html = await pageOf([
            { ...NODE, id: 'a', type: 'file', file: 'Garden/Pub.md'.replace('P', 'P\u0301') }
        ])
        expect(html).not.toContain('Intro of the published note')
    })
})

describe('a card of a published note', () => {
    test('a whole note card shows no property and not a hidden section of the store', async () => {
        const html = await pageOf([{ ...NODE, id: 'a', type: 'file', file: 'Garden/Pub.md' }])
        expect(html).toContain('Intro of the published note')
        expect(html).not.toContain('PROPLEAK')
        expect(html).not.toContain('secretprop')
    })

    test('a heading of the store that the note does not have shows no text of any note', async () => {
        const html = await pageOf([
            {
                ...NODE,
                id: 'a',
                type: 'file',
                file: 'Garden/Pub.md',
                subpath: '#SECRETHEAD"><img src=x onerror=alert(1)>'
            }
        ])
        expect(html).not.toContain('SECRETBODY')
        expect(html).not.toContain('<img')
    })

    test('a heading card shows that section only', async () => {
        const html = await pageOf([
            { ...NODE, id: 'a', type: 'file', file: 'Garden/Pub.md', subpath: '#Open section' }
        ])
        expect(html).toContain('Open section text')
        expect(html).not.toContain('Other section text')
    })
})

describe('a text card and a link card', () => {
    const text = (value: string): object => ({ ...NODE, id: 't', type: 'text', text: value })

    test('a link or an embed of a note that is not published reads as plain text', async () => {
        const html = await pageOf([
            text('See [[Garden/Secret]] and ![[Garden/Secret]] and [x](Garden/Secret.md)')
        ])
        expect(html).not.toContain('SECRETBODY')
        expect(html).not.toContain('href="/Garden/Secret')
    })

    test('an unpublished note named by a stale link of the entry stays plain text', async () => {
        const html = await pageOf([text('See [[Garden/Secret]] ![[Garden/Secret]]')], {
            links: [{ link: 'Garden/Secret', path: 'Garden/Secret.md' }]
        })
        expect(html).not.toContain('SECRETBODY')
        expect(html).not.toContain('href="/Garden/Secret')
    })

    test('raw HTML, a script and a javascript link never run', async () => {
        const html = await pageOf([
            text(
                '<script>alert(1)</script><img src=x onerror=alert(2)>[a](javascript:alert(3)) <a href="javascript:x" onclick="y">z</a>'
            )
        ])
        expect(html).not.toMatch(/<script/iu)
        expect(html).not.toMatch(/\son[a-z]+=/iu)
        expect(html).not.toMatch(/href="javascript:/iu)
    })

    test.each([
        'HTTP://example.org/',
        'javascript:alert(1)',
        'data:text/html,<script>1</script>',
        '//example.org/',
        'https://user:pw@example.org/',
        'https://user@example.org/',
        'https://example.org/\u0007',
        'https://example.org/ x',
        'https://'
    ])('the link card %j is a quiet chip', async (url) => {
        const html = await pageOf([{ ...NODE, id: 'l', type: 'link', url }])
        expect(html).not.toContain('<a href=')
        expect(html).not.toContain('pw@')
        expect(html).toContain('Not published')
    })

    test('a link card with a quote in its address cannot leave its attribute', async () => {
        const html = await pageOf([
            { ...NODE, id: 'l', type: 'link', url: 'https://example.org/"onmouseover="x' }
        ])
        expect(html).not.toMatch(/\sonmouseover=/u)
    })
})

describe('groups and edges', () => {
    test('a label of a group or an edge is text, never markup', async () => {
        const html = await pageOf(
            [
                { ...NODE, id: 'g', type: 'group', label: '<script>1</script>Garden/Secret.md' },
                { ...NODE, id: 'a', type: 'text', text: 'a' },
                { ...NODE, id: 'b', type: 'text', text: 'b' }
            ],
            { edges: [{ id: 'e', fromNode: 'a', toNode: 'b', label: '<img src=x onerror=1>' }] }
        )
        expect(html).not.toMatch(/<script/iu)
        expect(html).not.toMatch(/<img/iu)
    })

    test('a color that is no hexadecimal color never reaches an attribute', async () => {
        const html = await pageOf(
            [
                { ...NODE, id: 'a', type: 'text', text: 'a', color: '#fff" onload="1' },
                { ...NODE, id: 'g', type: 'group', color: 'red" onmouseover="1' }
            ],
            { edges: [{ id: 'e', fromNode: 'a', toNode: 'a', color: 'url(x.png)' }] }
        )
        expect(html).not.toContain('onload')
        expect(html).not.toContain('onmouseover')
        expect(html).not.toContain('url(x.png)')
    })

    test('an edge of a withheld card names nothing of the card', async () => {
        const html = await pageOf(
            [
                { ...NODE, id: 'a', type: 'text', text: 'a' },
                { ...NODE, x: 400, id: 'w', type: 'file', file: 'Garden/Secret.md' }
            ],
            { edges: [{ id: 'e', fromNode: 'a', toNode: 'w' }] }
        )
        for (const leak of LEAKS) expect(html).not.toContain(leak)
        expect(html).toContain('Not published')
    })
})

describe('an attachment and another canvas', () => {
    const image = (link: string): PublishedCanvas['attachments'] => [
        { link, key: 'ab'.repeat(32), url: `/-/a/${'ab'.repeat(32)}.png`, name: 'x.png' }
    ]

    test('a file card of an attachment that this canvas lacks is a chip', async () => {
        const html = await pageOf([{ ...NODE, id: 'a', type: 'file', file: 'Garden/other.png' }], {
            attachments: image('Garden/mine.png')
        })
        expect(html).not.toContain('other.png')
        expect(html).toContain('Not published')
    })

    test('a card of another canvas that is not published is a chip', async () => {
        const html = await pageOf([
            { ...NODE, id: 'a', type: 'file', file: 'Garden/Hidden board.canvas' }
        ])
        expect(html).not.toContain('Hidden board')
        expect(html).toContain('Not published')
    })

    test('a card of a published canvas is a link to its page, nothing of its cards', async () => {
        const other = canvas('Garden/Other.canvas', 'eeeeeeeeeeeeeeee')
        const html = await pageOf([{ ...NODE, id: 'a', type: 'file', file: other.vaultPath }], {
            extraCanvases: [
                {
                    canvas: other,
                    stored: {
                        edges: [],
                        nodes: [{ ...NODE, id: 'z', type: 'text', text: 'OTHERCARDTEXT' }]
                    }
                }
            ]
        })
        expect(html).toContain(other.path)
        expect(html).not.toContain('OTHERCARDTEXT')
    })
})

import { readCleanedCanvas } from './cleaned.ts'

describe('the strict read of a hostile store', () => {
    const SECRET = 'SECRETTEXT-Garden/Secret.md'
    const box = { x: 0, y: 0, width: 1, height: 1 }
    const read = (nodes: unknown[], edges: unknown[] = []): unknown =>
        readCleanedCanvas(JSON.stringify({ nodes, edges }), 'the canvas abc')

    test.each([
        ['a fraction', { ...box, id: 'a', type: 'text', text: SECRET, x: 0.5 }],
        ['a string number', { ...box, id: 'a', type: 'text', text: SECRET, y: '1' }],
        ['null', { ...box, id: 'a', type: 'text', text: SECRET, width: null }],
        ['a huge number', { ...box, id: 'a', type: 'text', text: SECRET, height: 1e300 }],
        ['an unknown key', { ...box, id: 'a', type: 'text', text: SECRET, extra: SECRET }],
        ['an unknown type', { ...box, id: 'a', type: 'mind', text: SECRET }],
        ['a text that is no string', { ...box, id: 'a', type: 'text', text: 1 }],
        ['a withheld card with a file', { ...box, id: 'a', type: 'withheld', file: SECRET }],
        ['a withheld card with a url', { ...box, id: 'a', type: 'withheld', url: SECRET }],
        ['a withheld card with a text', { ...box, id: 'a', type: 'withheld', text: SECRET }],
        ['a withheld card with a label', { ...box, id: 'a', type: 'withheld', label: SECRET }],
        // Issue 179 changed this case: a group may hold an image (the filter of
        // the build then keeps it only for an image attachment of the canvas),
        // so a background that is no text, and a style of no form, stop the build.
        [
            'a group with a background that is no text',
            { ...box, id: 'a', type: 'group', background: 1, label: SECRET }
        ],
        [
            'a group with a style of no form',
            { ...box, id: 'a', type: 'group', background: SECRET, backgroundStyle: SECRET }
        ],
        [
            'a group with a style and no image',
            { ...box, id: 'a', type: 'group', backgroundStyle: 'cover', label: SECRET }
        ],
        ['a type of the prototype chain', { ...box, id: 'a', type: 'constructor', text: SECRET }],
        ['a type __proto__', { ...box, id: 'a', type: '__proto__', text: SECRET }],
        ['a type toString', { ...box, id: 'a', type: 'toString', text: SECRET }]
    ])('%s stops the build with a message that holds no text', (_name, node) => {
        let message = ''
        try {
            read([node])
        } catch (error) {
            message = error instanceof Error ? error.message : String(error)
        }
        expect(message).toBe('the canvas abc is not a cleaned canvas')
    })

    test.each([
        ['an edge to a node that is not there', { id: 'e', fromNode: 'a', toNode: SECRET }],
        ['an edge with an unknown side', { id: 'e', fromNode: 'a', toNode: 'a', fromSide: SECRET }],
        ['an edge with an unknown key', { id: 'e', fromNode: 'a', toNode: 'a', note: SECRET }]
    ])('%s stops the build with a message that holds no text', (_name, edge) => {
        expect(() => read([{ ...box, id: 'a', type: 'group' }], [edge])).toThrow(
            'the canvas abc is not a cleaned canvas'
        )
    })

    test('a duplicate identity of a node is read as it is (the page shows no more than it holds)', () => {
        const nodes = [
            { ...box, id: 'a', type: 'withheld' },
            { ...box, id: 'a', type: 'text', text: 'two' }
        ]
        expect(read(nodes)).toBeDefined()
    })

    test('50,000 cards are read in a few seconds', () => {
        const nodes = Array.from({ length: 50_000 }, (_value, index) => ({
            ...box,
            id: `n${String(index)}`,
            type: 'text',
            text: 'x'
        }))
        const start = performance.now()
        read(nodes)
        expect(performance.now() - start).toBeLessThan(3_000)
    })

    test('a canvas entry with no stored canvas stops the build with no text of a path', async () => {
        const own = canvas('Garden/Lost.canvas', 'ffffffffffffffff')
        const build: CanvasBuild = {
            canvases: [own],
            notes: [],
            siteNotes: [],
            readStored: () => Promise.reject(new Error('ENOENT')),
            readNote: () => Promise.resolve(''),
            markup
        }
        const failure = await canvasPagesOf(build).then(
            () => undefined,
            (error: unknown) => error
        )
        expect(failure).toBeInstanceOf(Error)
    })
})

import { startOf } from './canvas-pages.ts'

describe('the start of a note on its card', () => {
    test('a comment block with a blank line inside shows no text of the comment', async () => {
        const source = '%%\nCOMMENTLEAK one\n\nCOMMENTLEAK two\n%%\n\nVisible text.\n'
        const whole = await markup(source)
        expect(whole).not.toContain('COMMENTLEAK')
        const start = startOf(source, 500)
        expect(await markup(start.text)).not.toContain('COMMENTLEAK')
    })

    test('a comment that a cut leaves open shows no text of the comment', async () => {
        const source = `Intro.\n\n${'x'.repeat(480)}\n\n%%\nCOMMENTLEAK one\n\nCOMMENTLEAK two\n%%\n`
        const start = startOf(source, 500)
        expect(await markup(start.text)).not.toContain('COMMENTLEAK')
    })
})

describe('the properties of a note on its card', () => {
    test.each([
        ['a byte order mark', '\uFEFF---\nsecretprop: PROPLEAK\n---\nBody text.\n'],
        ['a blank line first', '\n---\nsecretprop: PROPLEAK\n---\nBody text.\n'],
        ['a closing line with spaces', '---\nsecretprop: PROPLEAK\n---  \nBody text.\n'],
        ['an empty block of properties', '---\n---\nBody text.\n']
    ])('%s: the card shows no property', async (_name, source) => {
        const html = await markup(startOf(source, 500).text)
        expect(html).not.toContain('PROPLEAK')
        expect(html).not.toContain('secretprop')
    })

    // The public text of a note keeps its two lines `---` with nothing between
    // them when the text below would be read as properties (issue 6).
    test('an empty block of properties takes no text of the note away', () => {
        const text = '+++\nrating = 8\n+++\n\nStart.\n\n---\n\nMore.'
        expect(startOf(`---\n---\n${text}\n`, 500)).toEqual({ text, cut: false })
        expect(startOf('---\r\n---\r\n---\r\nStart.\r\n', 500).text).toStartWith('---')
        expect(startOf('---\na: 1\n---\nStart.\n', 500).text).toBe('Start.')
    })
})
