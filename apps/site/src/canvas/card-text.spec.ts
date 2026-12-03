import { describe, expect, test } from 'bun:test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
    FIXTURE_VAULT,
    checkHtml,
    readMarkdownForms,
    type FormCheck
} from '@dsebastien-website/testing'
import type { PublishedAttachment, PublishedCanvas, PublishedNote } from '../content-store.ts'
import { markdownProcessor } from '../rendering/markup.ts'
import type { SiteNote } from '../rendering/page.ts'
import { canvasFormsOf, type CanvasBuild } from './canvas-pages.ts'

// The text of a card, cleaned as the text of a note page (issue 175, D30 (d),
// D27, REN-03, REN-14), at the seam of the build: the forms of the corpus
// that a note page drops are dropped in a card, and a text card whose one
// line is an embed that cannot show is the chip of a withheld card, with no
// name of its file. Invented names only.

const renderer = await markdownProcessor().createRenderer({ syntaxHighlight: false })
const markup = async (text: string): Promise<string> => (await renderer.render(text)).code

const TIME = '2031-01-01T00:00:00Z'
const NODE = { x: 0, y: 0, width: 300, height: 200 }
const COMPOST_SOURCE = '# Compost\n\nTurn the heap every week.\n'

const compost: PublishedNote = {
    id: 'cccccccccccccccc',
    vaultPath: 'Garden/Compost.md',
    path: '/Garden/Compost',
    file: '-/note/cccccccccccccccc.html',
    markdownFile: '-/md/cccccccccccccccc.md',
    aliases: [],
    formerPaths: [],
    title: 'Compost',
    firstPublished: TIME,
    lastPublished: TIME,
    links: [],
    attachments: []
}

const PLANTS_BASE: PublishedAttachment = {
    link: 'Plants.base',
    key: 'aa/Plants.base',
    url: '/-/attachments/aa/Plants.base',
    name: 'Plants.base'
}

const SKETCH: PublishedAttachment = {
    link: 'Garden/sketch.png',
    key: 'bb/sketch.png',
    url: '/-/attachments/bb/sketch.png',
    name: 'sketch.png',
    width: 40,
    height: 20
}

/** The page and the Markdown form of an invented canvas `Beds.canvas` with these nodes. */
async function formsOf(
    nodes: object[],
    edges: object[] = []
): Promise<{ html: string; markdown: string }> {
    const own: PublishedCanvas = {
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
        // A link of a text card to a note that is not published keeps its item (rule 4 of "The list `links`").
        links: [
            { link: 'Compost', path: compost.vaultPath },
            { link: 'Winter plan (draft)', path: 'Garden/Winter plan (draft).md' }
        ],
        attachments: [PLANTS_BASE, SKETCH]
    }
    const siteNotes: SiteNote[] = [
        {
            vaultPath: compost.vaultPath,
            path: compost.path,
            markup: await markup(COMPOST_SOURCE),
            links: new Map(),
            files: new Map()
        }
    ]
    const build: CanvasBuild = {
        canvases: [own],
        notes: [compost],
        siteNotes,
        readStored: () => Promise.resolve(JSON.stringify({ edges, nodes })),
        readNote: () => Promise.resolve(COMPOST_SOURCE),
        markup
    }
    const forms = (await canvasFormsOf(build)).get(own.vaultPath)
    if (forms === undefined) throw new Error('no forms')
    return forms
}

/** The number of chips of withheld cards on the board. */
function chips(html: string): number {
    return html.split('data-canvas-chip').length - 1
}

/** The body of a note of the fixture vault, without its properties. */
async function bodyOf(note: string): Promise<string> {
    const source = (await readFile(join(FIXTURE_VAULT, note), 'utf8')).replaceAll('\r\n', '\n')
    return source.replace(/^---\n[\s\S]*?\n---\n/u, '')
}

/** The forms of the corpus that a note page drops (REN-03, REN-14, REN-15). */
const DROPPED_FORMS = [
    'meta-bind-inline',
    'meta-bind-block',
    'live-dataview',
    'live-base',
    'comment-percent',
    'comment-html',
    'frozen-dataview-table',
    'raw-html'
]

/** The checks of a form that say what the page drops. */
function dropChecks(checks: readonly FormCheck[]): FormCheck[] {
    return checks.filter(
        (check) => 'lacks' in check || 'lacksText' in check || ('has' in check && check.count === 0)
    )
}

describe('the text of a card, cleaned as the text of a note page (issue 175)', () => {
    const forms = readMarkdownForms()

    for (const id of DROPPED_FORMS) {
        test(`the form ${id} that a note page drops is dropped in a card`, async () => {
            const form = (await forms).find((one) => one.id === id)
            if (form === undefined) throw new Error(`no form ${id}`)
            const checks = dropChecks(form.checks)
            expect(checks.length).toBeGreaterThan(0)
            const { html } = await formsOf([
                { ...NODE, id: 't', type: 'text', text: await bodyOf(form.note) }
            ])
            expect(await checkHtml(html, checks)).toEqual([])
        })
    }
})

describe('a text card whose one line is an embed that cannot show (issue 175, D27)', () => {
    const cases: { name: string; text: string; lacks: string[] }[] = [
        {
            name: 'an embed of a note that is not published',
            text: '![[Winter plan (draft)]]',
            lacks: ['Winter plan']
        },
        {
            name: 'an embed of a heading of a note that is not published, with white space around it',
            text: '\n  ![[Winter plan (draft)#Seed order|the seeds]]  \n',
            lacks: ['Winter plan', 'Seed order', 'the seeds']
        },
        {
            name: 'an embed of a missing note',
            text: '![[Quillmoss ledger]]',
            lacks: ['Quillmoss']
        },
        {
            name: 'an embed of a file that is no attachment of the canvas',
            text: '![[Private/hedge map.png]]',
            lacks: ['hedge map', 'Private']
        },
        {
            name: 'a Markdown image of a file that is no attachment of the canvas',
            text: '![the hedge](Private/hedge%20map.png)',
            lacks: ['hedge map', 'the hedge', 'Private']
        },
        {
            name: 'an embed of a canvas that the build does not publish (issue 166)',
            text: '![[Bed layout.canvas]]',
            lacks: ['Bed layout']
        },
        {
            name: 'an embed of a base: a view of a plugin',
            text: '![[Plants.base]]',
            lacks: ['Plants', '/-/attachments/aa/']
        }
    ]
    for (const each of cases) {
        test(`${each.name} is a chip, with no name of its file`, async () => {
            const { html, markdown } = await formsOf(
                [
                    { ...NODE, id: 'a', type: 'text', text: 'Sow beans' },
                    { ...NODE, id: 'b', type: 'text', text: each.text, y: 300, color: '2' }
                ],
                [{ id: 'e', fromNode: 'a', toNode: 'b', label: 'then' }]
            )
            expect(chips(html)).toBe(1)
            expect(html).toContain('<span class="chip" data-pagefind-ignore>Not published</span>')
            expect(html).toContain('>Leads to <a href="#canvas-card-2">Not published</a>')
            expect(markdown).toContain('\n\nNot published\n')
            expect(markdown).toContain('- Sow beans -> Not published: then\n')
            for (const text of each.lacks) {
                expect(html).not.toContain(text)
                expect(markdown).not.toContain(text)
            }
        })
    }

    test('an embed that shows stays: a published note, an image of the canvas', async () => {
        const { html } = await formsOf([
            { ...NODE, id: 'a', type: 'text', text: '![[Compost]]' },
            { ...NODE, id: 'b', type: 'text', text: '![[Garden/sketch.png]]', y: 300 }
        ])
        expect(chips(html)).toBe(0)
        expect(html).toContain('Turn the heap every week.')
        expect(html).toContain('src="/-/attachments/bb/sketch.png"')
    })

    test('an embed of a published canvas is a link to its page, never a board, and no chip (issue 166, D8)', async () => {
        const { html, markdown } = await formsOf([
            { ...NODE, id: 'a', type: 'text', text: '![[Beds.canvas]]' },
            { ...NODE, id: 'b', type: 'text', text: 'See [[beds.CANVAS#North|the beds]]', y: 300 }
        ])
        expect(chips(html)).toBe(0)
        expect(html).not.toContain('data-cv-embed')
        expect(html).toContain('<a href="/Beds.canvas">Beds.canvas</a>')
        expect(html).toContain('<a href="/Beds.canvas">the beds</a>')
        expect(markdown).toContain('\n\n![[Beds.canvas]]\n')
    })

    test('a card with more than the embed is no chip: the embed is plain text, as on a note page (D6)', async () => {
        const { html } = await formsOf([
            { ...NODE, id: 'a', type: 'text', text: 'See ![[Winter plan (draft)]]' },
            {
                ...NODE,
                id: 'b',
                type: 'text',
                text: '![[Quillmoss]]\n![[Bed layout.canvas]]',
                y: 300
            },
            { ...NODE, id: 'c', type: 'text', text: '[[Winter plan (draft)]]', y: 600 },
            { ...NODE, id: 'd', type: 'text', text: '![[Plants.base]] and more', y: 900 }
        ])
        expect(chips(html)).toBe(0)
        expect(html).toContain('<span class="not-published">Winter plan (draft)</span>')
        expect(html).toContain('/-/attachments/aa/Plants.base')
    })
})

describe('what the conversion drops counts for nothing beside a lone embed (issue 175)', () => {
    test('invisible format characters and an empty line beside the embed leave a chip', async () => {
        const { html, markdown } = await formsOf([
            { ...NODE, id: 'a', type: 'text', text: '​![[Quillmoss]]⁠﻿' },
            { ...NODE, id: 'b', type: 'text', text: '![[Quillmoss]]\n\n%%a note%%\n\n', y: 300 },
            { ...NODE, id: 'c', type: 'text', text: '<!-- a note -->\n![[Quillmoss]]', y: 600 }
        ])
        expect(chips(html)).toBe(3)
        expect(html).not.toContain('Quillmoss')
        expect(markdown).not.toContain('Quillmoss')
    })
})

describe('the name of a text card is the first line that the card shows (issue 175)', () => {
    /** The "Leads to" name and the edge line of the Markdown form of a card of this text. */
    async function namesOf(text: string): Promise<{ page: string; edge: string }> {
        const { html, markdown } = await formsOf(
            [
                { ...NODE, id: 'a', type: 'text', text: 'Sow' },
                { ...NODE, id: 'b', type: 'text', text, y: 300 }
            ],
            [{ id: 'e', fromNode: 'a', toNode: 'b' }]
        )
        const page = /Leads to <a href="#canvas-card-\d+">([^<]*)<\/a>/u.exec(html)?.[1] ?? ''
        const edge = /^- Sow -> (.*)$/mu.exec(markdown)?.[1] ?? ''
        return { page, edge }
    }

    test.each([
        ['%%Hidden words%%\nSow beans', 'Sow beans'],
        ['`INPUT[toggle:Hidden]`\n# Beans *early*', 'Beans early'],
        ['- [ ] Water the beds\n- Weed', 'Water the beds'],
        ['See ![[Winter plan (draft)#Frost|the frost]] soon', 'See the frost soon'],
        ['![[Garden/sketch.png]]', 'Garden/sketch.png'],
        ['| Bed | Crop |\n| - | - |\n| 1 | Kale |', 'Bed Crop']
    ])('%j is named %j', async (text, name) => {
        expect(await namesOf(text)).toEqual({ page: name, edge: name })
    })

    test('a card that shows no text is named as an empty card', async () => {
        expect(await namesOf('%%only a note%%\n<!-- and a comment -->')).toEqual({
            page: 'An empty card',
            edge: 'An empty card'
        })
    })
})
