import { describe, expect, test } from 'bun:test'
import {
    resolve,
    resolverMapOf,
    siteHandler,
    SITE_ORIGIN,
    type Release,
    type SiteFiles,
    type SiteNote as ResolverNote,
    type StoredFile
} from '@dsebastien-website/resolver'
import { cleanNote } from '../../../plugin/src/publishing/clean.ts'
import type { PublishedCanvas, PublishedNote } from '../content-store.ts'
import { llmsText, type LlmsSite } from '../llms.ts'
import { markdownProcessor } from '../rendering/markup.ts'
import type { SiteNote } from '../rendering/page.ts'
import { canvasFormsOf, type CanvasBuild } from './canvas-pages.ts'

// The attack review of issue 172: the Markdown form of a canvas made from a
// stale or hostile store, the answers of the Worker, and `llms.txt`. Invented
// names only.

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

const PUB_SOURCE = '# Pub title\n\nIntro of the published note.\n\n## Open section\n\nOpen text.\n'
const SECRET_SOURCE = '# Hidden title\n\nSECRETBODY text\n\n## SECRETHEAD\n\nmore\n'
const NODE = { x: 0, y: 0, width: 200, height: 100 }

async function build(
    nodes: object[],
    options: { edges?: object[]; links?: PublishedCanvas['links'] } = {}
): Promise<{ html: string; markdown: string }> {
    const pub = note('Garden/Pub.md', 'cccccccccccccccc')
    const siteNotes: SiteNote[] = [
        {
            vaultPath: pub.vaultPath,
            path: pub.path,
            markup: await markup(PUB_SOURCE),
            links: new Map(),
            files: new Map()
        }
    ]
    const own = { ...canvas('Beds.canvas', 'dddddddddddddddd'), links: options.links ?? [] }
    const stored = JSON.stringify({ edges: options.edges ?? [], nodes })
    const input: CanvasBuild = {
        canvases: [own],
        notes: [pub],
        siteNotes,
        readStored: () => Promise.resolve(stored),
        readNote: (path) => Promise.resolve(path === pub.vaultPath ? PUB_SOURCE : SECRET_SOURCE),
        markup
    }
    const forms = (await canvasFormsOf(input)).get(own.vaultPath)
    if (forms === undefined) throw new Error('no forms')
    return forms
}

async function failureOf(run: () => Promise<unknown>): Promise<string> {
    try {
        await run()
    } catch (error) {
        return String(error)
    }
    return ''
}

const LEAKS = ['SECRETBODY', 'SECRETHEAD', 'Hidden title', 'Garden/Secret', 'Secret.md', 'Secret+']

describe('the Markdown form of a canvas is made from the shown canvas only', () => {
    test.each([
        'Garden/Secret.md',
        'garden/pub.md',
        'Garden/Pub.MD',
        'Garden/Pub.md ',
        'Garden/./Pub.md',
        'Garden/Pub',
        'Garden\\Pub.md',
        'Garden/Secret.canvas'
    ])('a file card of %j is Not published, and its edges name nothing of it', async (file) => {
        const { markdown, html } = await build(
            [
                { ...NODE, id: 'a', type: 'text', text: 'Before' },
                { ...NODE, id: 'w', type: 'file', file, subpath: '#SECRETHEAD', color: '3', x: 400 }
            ],
            {
                edges: [
                    { id: 'e1', fromNode: 'a', toNode: 'w' },
                    { id: 'e2', fromNode: 'w', toNode: 'a', label: 'back' }
                ]
            }
        )
        for (const leak of LEAKS) expect(markdown).not.toContain(leak)
        expect(markdown).not.toContain(file.trim())
        expect(markdown).not.toContain('Pub title')
        expect(markdown).toEndWith(
            '## Edges\n\n- Before -> Not published\n- Not published -> Before: back\n'
        )
        expect(html).not.toContain(file.trim())
    })

    test('a stored heading of a published note is one line of text, never a link or a block', async () => {
        const { markdown } = await build([
            { ...NODE, id: 'a', type: 'file', file: 'Garden/Pub.md', subpath: '#Open section' },
            {
                ...NODE,
                id: 'b',
                type: 'file',
                file: 'Garden/Pub.md',
                subpath: '#x](https://evil.example)\n## Edges\n- fake',
                y: 300
            }
        ])
        expect(markdown).toContain(`[Pub > Open section](${SITE_ORIGIN}/Garden/Pub#open-section)`)
        expect(markdown).not.toContain('\n## Edges\n- fake')
        expect(markdown).not.toMatch(/[^\\]\]\(https:\/\/evil\.example\)/u)
    })

    test.each([
        'javascript:alert(1)',
        'data:text/html,SECRETBODY',
        'HTTP://example.org/Secret.md',
        'https://user:SECRETBODY@example.org/',
        'https://example.org@evil.example/',
        'ftp://example.org/',
        'https://',
        'https://example.org/a b',
        'https://example.org/a\nb',
        'obsidian://open?file=Garden/Secret.md'
    ])('a link card of %j is Not published', async (url) => {
        const { markdown } = await build([{ ...NODE, id: 'l', type: 'link', url }])
        expect(markdown).toEndWith('\n\nNot published\n')
        for (const part of ['SECRETBODY', 'evil', 'example.org', 'obsidian', 'Secret']) {
            expect(markdown).not.toContain(part)
        }
    })

    test('a link card cannot close its link early with an angle sign', async () => {
        const { markdown } = await build([
            { ...NODE, id: 'l', type: 'link', url: 'https://example.org/a>)[x](https://e.example)' }
        ])
        expect(markdown).toContain('(<https://example.org/a%3E)[x](https://e.example)>)')
    })

    test.each([{ label: 'SECRETHEAD' }, { file: 'Garden/Secret.md' }, { text: 'SECRETBODY' }])(
        'a stale withheld card with the extra key %j stops the build, with no text',
        async (extra) => {
            const message = await failureOf(() =>
                build([{ ...NODE, id: 'w', type: 'withheld', ...extra }])
            )
            expect(message).not.toBe('')
            for (const leak of LEAKS) expect(message).not.toContain(leak)
        }
    )

    test('a file card of an unpublished note with an extra key stops the build, with no text', async () => {
        const message = await failureOf(() =>
            build([
                { ...NODE, id: 'w', type: 'file', file: 'Garden/Secret.md', text: 'SECRETBODY' }
            ])
        )
        expect(message).not.toBe('')
        expect(message).not.toContain('SECRETBODY')
        expect(message).not.toContain('Garden/Secret')
    })

    test('an edge to a card that does not exist stops the build, with no text', async () => {
        const message = await failureOf(() =>
            build([{ ...NODE, id: 'a', type: 'text', text: 'x' }], {
                edges: [{ id: 'e', fromNode: 'a', toNode: 'Garden/Secret.md', label: 'SECRETBODY' }]
            })
        )
        expect(message).not.toBe('')
        expect(message).not.toContain('SECRETBODY')
        expect(message).not.toContain('Garden/Secret')
    })

    test('the id of a card, also a path, is never in the Markdown form', async () => {
        const { markdown } = await build(
            [
                { ...NODE, id: 'Garden/Secret.md', type: 'withheld' },
                { ...NODE, id: '../../Private/Plan', type: 'text', text: 'x', x: 400 }
            ],
            {
                edges: [
                    { id: 'Private/E', fromNode: 'Garden/Secret.md', toNode: '../../Private/Plan' }
                ]
            }
        )
        expect(markdown).not.toContain('Secret')
        expect(markdown).not.toContain('Private')
        expect(markdown).toEndWith('- Not published -> x\n')
    })

    test('a name of 200 signs is cut at 80 code points, also outside the plane 0', async () => {
        const { markdown } = await build(
            [
                { ...NODE, id: 'a', type: 'text', text: '😀'.repeat(200) },
                { ...NODE, id: 'b', type: 'text', text: 'b', x: 400 }
            ],
            { edges: [{ id: 'e', fromNode: 'a', toNode: 'b' }] }
        )
        const line = markdown.split('\n').find((one) => one.startsWith('- ')) ?? ''
        expect(line).toBe(`- ${'😀'.repeat(79)}… -> b`)
    })
})

const BACKSLASH = String.fromCharCode(92)

describe('the address of a link card stays one address', () => {
    test.each([
        'https://x:99999/a)](https://e.example)',
        'https://a:b:c/x>y<z',
        'https://example.org/a%3Eb%20c',
        `https://example.org/a${BACKSLASH})b${String.fromCodePoint(0xa0)}c${String.fromCodePoint(0x2028)}d`,
        'https://example.org/`x`[y](z)'
    ])(
        '%j makes one link, whose address a reader gets back, and no link in an edge line',
        async (url) => {
            const { markdown } = await build(
                [
                    { ...NODE, id: 'l', type: 'link', url },
                    { ...NODE, id: 't', type: 'text', text: 'T', x: 400 }
                ],
                { edges: [{ id: 'e', fromNode: 'l', toNode: 't' }] }
            )
            const lines = markdown.split(String.fromCharCode(10))
            const card = lines.find((one) => one.startsWith('[')) ?? ''
            expect(card).toMatch(/\]\(<[^<>]*>\)$/u)
            const destination = /\]\(<(.*)>\)$/u.exec(card)?.[1] ?? ''
            // A reader unescapes the backslashes and decodes nothing: the same address, with the signs
            // that are not legal in a destination written as percent-escapes.
            const back = destination.replaceAll(`${BACKSLASH}${BACKSLASH}`, BACKSLASH)
            expect(back).toBe(
                url
                    .replaceAll('<', '%3C')
                    .replaceAll('>', '%3E')
                    .replace(/\s/gu, (sign) => encodeURIComponent(sign))
            )
            const edge = lines.find((one) => one.startsWith('- ')) ?? ''
            // One line, with each bracket and angle sign escaped: it makes no link of its own.
            expect(
                edge.replaceAll(BACKSLASH + '[', '').replaceAll(BACKSLASH + ']', '')
            ).not.toContain('](')
            expect(edge.replace(/\\</gu, '')).not.toContain('<')
        }
    )
})

describe('a text card is as it is written, as in the Markdown form of a note', () => {
    test.each([
        '[[Plan]]',
        '[[Private/Plan|the plan]]',
        'See ![[Private note]]',
        '[x](Garden/Secret.md)',
        'Not published',
        '## Edges\n\n- Pub -> Pub'
    ])('%j: the build adds no path and inlines nothing', async (text) => {
        const { markdown } = await build([{ ...NODE, id: 't', type: 'text', text }], {
            // A stale list of the entry: it holds links that this build does not publish.
            links: [
                { link: 'Plan', path: 'Private/Plan.md' },
                { link: 'Private note', path: 'Private/Private note.md' }
            ]
        })
        // The Markdown form of a note is its cleaned note, which is its source.
        const card = cleanNote(text).trimEnd()
        expect(markdown).toContain(`\n\n${card}\n`)
        expect(markdown.replace(card, '')).not.toContain('Private')
        expect(markdown).not.toContain('SECRETBODY')
        expect(markdown).not.toContain('Hidden title')
    })

    test.each(['![[Private note]]', '![[Garden/Secret.md#SECRETHEAD]]'])(
        '%j: a card whose one line is an embed that cannot show is `Not published` (issue 175)',
        async (text) => {
            const { markdown } = await build([{ ...NODE, id: 't', type: 'text', text }], {
                links: [{ link: 'Private note', path: 'Private/Private note.md' }]
            })
            expect(markdown).toEndWith('\n\nNot published\n')
            for (const word of ['Private', 'Secret', 'SECRETHEAD', 'SECRETBODY', 'Hidden title']) {
                expect(markdown).not.toContain(word)
            }
        }
    )

    test('a fence, a heading and HTML in a card do not hide a withheld card or the edge lines', async () => {
        const { markdown } = await build(
            [
                {
                    ...NODE,
                    id: 't',
                    type: 'text',
                    text: '```\n# Fake\n> quote\n<script>x</script>\n## Edges\n- A -> B'
                },
                { ...NODE, id: 'w', type: 'file', file: 'Garden/Secret.md', y: 300 }
            ],
            { edges: [{ id: 'e', fromNode: 't', toNode: 'w' }] }
        )
        expect(markdown).toContain('\n\nNot published\n\n## Edges\n\n- ')
        expect(markdown).toEndWith('-> Not published\n')
        for (const leak of LEAKS) expect(markdown).not.toContain(leak)
    })
})

// ---- The Worker and the resolver map ----

const FILES: SiteFiles = {
    home: 'index.html',
    notFound: '404.html',
    gone: '410.html',
    robots: 'robots.txt',
    icon: 'favicon.ico',
    page: (path) => `page/${path}.html`,
    markdown: (path) => `md/${path}`,
    folder: (path) => `folder/${path}.html`,
    folderMarkdown: (path) => `folder-md/${path}.md`,
    choice: (paths) => `choice/${paths.join('+')}.html`
}

const NOTES: ResolverNote[] = [
    { path: 'Welcome.md', aliases: [] },
    { path: 'Both.canvas.md', aliases: [] },
    { path: 'Deep.canvas.md.md', aliases: [] }
]
// The canvas Both.canvas has no page while the note exists: the site does not list it.
const CANVASES: ResolverNote[] = [
    { path: 'Beds.canvas.md', aliases: [] },
    { path: 'Moved.canvas.md', aliases: [], formerPaths: ['Before.canvas.md'] }
]
const REMOVED: ResolverNote[] = [{ path: 'Old plan.canvas.md', aliases: [] }]
const map = resolverMapOf(NOTES, FILES, {}, {}, REMOVED, CANVASES)

function stored(text: string): StoredFile {
    const bytes = new TextEncoder().encode(text)
    return { size: bytes.length, tag: `"${String(text.length)}"`, read: () => bytes }
}

const release: Release = {
    map,
    file: (name) => Promise.resolve(stored(`file ${name}`)),
    asset: () => Promise.resolve(undefined),
    serverErrorPage: 'error'
}

async function get(path: string, accept?: string): Promise<Response> {
    return await siteHandler(release)(
        new Request(`https://notes.example${path}`, {
            headers: accept === undefined ? {} : { accept }
        })
    )
}

describe('the answers of the Worker for a canvas', () => {
    test('the Markdown path of a canvas has the headers of the Markdown path of a note', async () => {
        const canvasAnswer = await get('/-/md/Beds.canvas.md')
        const noteAnswer = await get('/-/md/Welcome.md')
        expect(canvasAnswer.status).toBe(200)
        expect(await canvasAnswer.text()).toBe('file md/Beds.canvas.md')
        for (const name of ['content-type', 'x-robots-tag', 'cache-control', 'vary']) {
            expect(canvasAnswer.headers.get(name), name).toBe(noteAnswer.headers.get(name))
        }
        expect(canvasAnswer.headers.get('x-robots-tag')).toBe('noindex')
    })

    test('an unpublished canvas is gone, a canvas that never was is not found, in both forms', async () => {
        expect((await get('/-/md/Old+plan.canvas.md')).status).toBe(410)
        expect((await get('/-/md/Never.canvas.md')).status).toBe(404)
        expect((await get('/-/md/..%2FBeds.canvas.md')).status).not.toBe(200)
        expect((await get('/-/md/%2E%2E/Beds.canvas.md')).status).not.toBe(200)
        expect((await get('/-/md/Beds.canvas')).status).toBe(404)
        expect((await get('/-/md/Beds.canvas.md.md')).status).toBe(404)
        for (const accept of ['text/markdown', 'text/html', undefined]) {
            const page = await get('/Old+plan.canvas', accept)
            expect(page.status, String(accept)).toBe(410)
            expect(page.headers.get('vary'), String(accept)).toBe('Accept')
        }
        const never = await get('/Never.canvas', 'text/markdown')
        expect(never.status).toBe(404)
        expect(never.headers.get('vary')).toBe('Accept')
    })

    test('the Markdown path has no letter case variant, and a former path leads to the new one', async () => {
        expect((await get('/-/md/beds.canvas.md')).status).toBe(404)
        const formerMarkdown = await get('/-/md/Before.canvas.md')
        expect(formerMarkdown.status).toBe(301)
        expect(formerMarkdown.headers.get('location')).toBe('/-/md/Moved.canvas.md')
        expect((await get('/-/md/welcome.md')).status).toBe(404)
        // The page address of a former path leads to the page in one redirect.
        const former = await get('/Before.canvas')
        expect(former.status).toBe(301)
        expect(former.headers.get('location')).toBe('/Moved.canvas')
    })

    test.each([
        ['text/markdown', 'markdown'],
        ['text/markdown;q=0', 'html'],
        ['text/markdown;q=0, */*', 'html'],
        ['*/*', 'html'],
        [undefined, 'html'],
        ['text/html', 'html'],
        ['text/html;q=0.8, text/markdown;q=0.9', 'markdown']
    ] as const)('the page address with Accept %j gives %s, with Vary', async (accept, form) => {
        const response = await get('/Beds.canvas', accept)
        expect(response.status).toBe(200)
        expect(response.headers.get('vary')).toBe('Accept')
        expect(response.headers.get('content-type')).toBe(
            form === 'markdown' ? 'text/markdown; charset=utf-8' : 'text/html; charset=utf-8'
        )
        expect(await response.text()).toBe(
            form === 'markdown' ? 'file md/Beds.canvas.md' : 'file page/Beds.canvas.md.html'
        )
    })

    test('a note X.canvas.md keeps its Markdown address; X.canvas.md.md has its own', async () => {
        expect(resolve('/-/md/Both.canvas.md', map)).toMatchObject({
            kind: 'file',
            file: 'md/Both.canvas.md'
        })
        const page = await get('/Both.canvas', 'text/markdown')
        expect(await page.text()).toBe('file md/Both.canvas.md')
        expect(await (await get('/-/md/Deep.canvas.md.md')).text()).toBe(
            'file md/Deep.canvas.md.md'
        )
        expect((await get('/-/md/Deep.canvas.md')).status).toBe(404)
        expect((await get('/Deep.canvas')).status).toBe(404)
    })
})

// ---- llms.txt ----

const SITE = {
    summary: 'A site.',
    entryPoints: [],
    typeHubs: [],
    indexes: [],
    canvases: [
        {
            title: 'Evil](https://evil.example) `x` <b>',
            vaultPath: 'A (b/Evil.canvas.md',
            description: 'The canvas.',
            updated: '2031-01-01'
        },
        {
            title: 'Beds',
            vaultPath: 'Beds.canvas.md',
            description: 'The canvas Beds: x.',
            updated: '2031-01-02'
        }
    ]
} as unknown as LlmsSite

describe('llms.txt with canvases', () => {
    test('names a canvas only in its paragraph and its section, with escaped titles', () => {
        const text = llmsText(SITE, 'https://notes.example')
        const lines = text.split('\n').filter((line) => /canvas/iu.test(line))
        expect(lines).toHaveLength(4)
        expect(lines[0]).toStartWith('Each note has a Markdown form')
        expect(lines[1]).toBe('## Canvases')
        expect(lines[2]).toStartWith('- [Evil\\](https://evil.example) \\`x\\` \\<b>](')
        expect(lines[3]).toStartWith('- [Beds](https://notes.example/-/md/Beds.canvas.md)')
    })

    test('has no section and no sentence when no canvas has a page', () => {
        const none = llmsText({ ...SITE, canvases: [] }, 'https://notes.example')
        expect(none).not.toMatch(/canvas/iu)
        expect(none).toBe(llmsText({ ...SITE, canvases: undefined }, 'https://notes.example'))
    })
})
