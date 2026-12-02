import { describe, expect, test } from 'bun:test'
import type { PublishedAttachment, PublishedCanvas, PublishedNote } from '../content-store.ts'
import { markdownProcessor } from '../rendering/markup.ts'
import { canvasFormsOf } from './canvas-pages.ts'

// The attack review of issue 175 at the seam of the page step
// (`canvasFormsOf()`): which text card is the chip of a withheld card, and
// what a card shows of the forms that a note page drops. Invented names only.

const renderer = await markdownProcessor().createRenderer({ syntaxHighlight: false })
const markup = async (text: string): Promise<string> => (await renderer.render(text)).code

const TIME = '2031-01-01T00:00:00Z'
const NODE = { x: 0, y: 0, width: 300, height: 200 }
const MULCH_SOURCE = '# Mulch\n\nSpread it thin.\n'

const mulch: PublishedNote = {
    id: 'cccccccccccccccc',
    vaultPath: 'Garden/Mulch.md',
    path: '/Garden/Mulch',
    file: '-/note/cccccccccccccccc.html',
    markdownFile: '-/md/cccccccccccccccc.md',
    aliases: [],
    formerPaths: [],
    title: 'Mulch',
    firstPublished: TIME,
    lastPublished: TIME,
    links: [],
    attachments: []
}

const attachment = (link: string, name: string): PublishedAttachment => ({
    link,
    key: `aa/${name}`,
    url: `/-/attachments/aa/${name}`,
    name
})

/** The page and the Markdown form of `Beds.canvas`: a card `Sow` with an edge to a card of this text. */
async function formsOf(text: string): Promise<{ html: string; markdown: string; chips: number }> {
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
        links: [
            { link: 'Mulch', path: mulch.vaultPath },
            { link: 'Zorbleaf', path: 'Private/Zorbleaf.md' }
        ],
        attachments: [
            attachment('Herbs.BASE', 'Herbs.BASE'),
            { ...attachment('Garden/sketch.png', 'sketch.png'), width: 40, height: 20 }
        ]
    }
    const forms = await canvasFormsOf({
        canvases: [own],
        notes: [mulch],
        siteNotes: [
            {
                vaultPath: mulch.vaultPath,
                path: mulch.path,
                markup: await markup(MULCH_SOURCE),
                links: new Map(),
                files: new Map()
            }
        ],
        readStored: () =>
            Promise.resolve(
                JSON.stringify({
                    nodes: [
                        { ...NODE, id: 'a', type: 'text', text: 'Sow' },
                        { ...NODE, id: 't', type: 'text', text, y: 300 }
                    ],
                    edges: [{ id: 'e', fromNode: 'a', toNode: 't' }]
                })
            ),
        readNote: () => Promise.resolve(MULCH_SOURCE),
        markup
    })
    const result = forms.get(own.vaultPath)
    if (result === undefined) throw new Error('no forms')
    return { ...result, chips: result.html.split('data-canvas-chip').length - 1 }
}

describe('a lone embed that cannot show is a chip, whatever is around it (issue 175)', () => {
    test.each([
        '![[Zorbleaf]]',
        '\n  ![[Zorbleaf]]  \n',
        '![[Zorbleaf]] %%a note to self%%',
        '![[Zorbleaf]]\n%%\nseveral lines\n%%',
        '![[Zorbleaf]]<!-- a note to self -->',
        '![[zorbleaf]]',
        '![[ZORBLEAF#Inner|Other words]]',
        '![[Zorbleaf.md]]',
        '![x](Private/Zorbleaf.md)',
        '![[Herbs.BASE]]',
        '![[Sorrel.Base#view]]',
        '![[Zorbleaf.CANVAS]]',
        '![[Zorbleaf]] ^blockid',
        '![[Zorbleaf]]\n\n```dataview\nLIST\n```',
        '![[Zorbleaf]]\n\n<script>x</script>'
    ])('%j is a chip with no name of its target', async (text) => {
        const { html, markdown, chips } = await formsOf(text)
        expect(chips).toBe(1)
        for (const word of ['Zorbleaf', 'zorbleaf', 'ZORBLEAF', 'Herbs', 'Sorrel', 'Inner']) {
            expect(html).not.toContain(word)
            expect(markdown).not.toContain(word)
        }
    })

    // Red on 46fcbdf2: the conversion of a note drops the comment, so the card
    // shows one embed that cannot show and nothing else, but the rule reads
    // an empty paragraph or a line break beside it and keeps the card. The
    // page, the list, the edge and the Markdown form then name the note.
    test.each([
        '%%a note to self%%\n![[Zorbleaf]]',
        '![[Zorbleaf]]\n%%a note to self%%',
        '![[Zorbleaf]]\n\n%%a note to self%%',
        '%%a note to self%%\n\n![[Zorbleaf]]'
    ])('%j: a comment line beside the embed does not stop the chip', async (text) => {
        const { html, markdown, chips } = await formsOf(text)
        expect(chips).toBe(1)
        expect(html).not.toContain('Zorbleaf')
        expect(markdown).not.toContain('Zorbleaf')
    })
})

describe('an embed that can show stays (issue 175)', () => {
    test.each([
        '![[Mulch]]',
        '![[Mulch|other words]]',
        '![[Garden/sketch.png]]',
        '![[Garden/sketch.png|100]]',
        '![](Garden/sketch.png)'
    ])('%j is no chip', async (text) => {
        expect((await formsOf(text)).chips).toBe(0)
    })
})

describe('the name of a text card drops what a note page drops (issue 175, REN-03, REN-14)', () => {
    // Red on 46fcbdf2 (and on d1792df9): the name of a text card on the
    // "Leads to" line of the page is the first line of its raw text, so a
    // comment, Meta Bind code, an inline query or raw HTML that the card
    // itself drops shows as text on the page of the canvas.
    test.each([
        '%%Wraith words of the author%%\nSow beans',
        '<!-- Wraith words of the author -->\nSow beans',
        '`INPUT[toggle:Wraith]`\nSow beans',
        '`= this.Wraith`\nSow beans',
        '`$= dv.Wraith()`\nSow beans',
        '<span onclick="Wraith()">x</span>\nSow beans'
    ])('%j: the page shows nothing of the dropped form', async (text) => {
        const { html } = await formsOf(text)
        expect(html).not.toContain('Wraith')
    })
})

describe('the plain-text rule of D6 is the one of main for a card with more words', () => {
    test('a heading, a block and a folder of a link that cannot show stay out of the page', async () => {
        const { html } = await formsOf('See ![[Private/Zorbleaf#Inner heading|Quillon]]')
        expect(html).toContain('<span class="not-published">Quillon</span>')
        for (const word of ['Private/', 'Inner heading']) {
            expect(html).not.toContain(word)
        }
    })
})
