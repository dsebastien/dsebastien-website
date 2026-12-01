import { describe, expect, test } from 'bun:test'
import { inlineCodeOf } from '../../apps/site/src/page-policy.ts'
import { NOT_PUBLISHED } from './render.ts'
import { buildSite } from './site.ts'
import { CANVASES, PRIVATE_PATH, PRIVATE_TEXT } from './vault.ts'

// The whole path of the prototype on the invented vault: the filter of the
// tool, the text that reaches the content store, the Markdown processor and
// the page step of the site, and the fragment of the page.

const site = await buildSite()
const pageOf = (title: string): string =>
    site.pages.find((page) => page.title === title)?.html ?? ''
const plan = pageOf('Garden plan')
const journal = pageOf('Garden journal')

/** What must never leave the vault: the path of the note that is not published, its parts, its heading and its text. */
const PRIVATE = [
    PRIVATE_PATH,
    '30 Private',
    'Neighbour dispute',
    'Neighbour',
    'Fence costs',
    PRIVATE_TEXT
]

describe('the card of a note that is not published', () => {
    test('the canvas of the vault does point to that note: the test has something to find', async () => {
        const source = await CANVASES[0]?.text()
        expect(source).toContain(PRIVATE_PATH)
        expect(source).toContain('#Fence costs')
    })

    test('reaches the content store with no path and no heading of the note', () => {
        expect(site.stored.size).toBe(2)
        for (const text of site.stored.values()) {
            for (const secret of PRIVATE) expect(text).not.toContain(secret)
        }
        expect(site.stored.get('10 Garden/Garden plan.canvas')).toContain('"type": "withheld"')
    })

    test('shows on no page with a path or a text of the note', () => {
        expect(site.pages.length).toBeGreaterThan(4)
        for (const page of site.pages) {
            for (const secret of PRIVATE) expect(page.html).not.toContain(secret)
        }
    })

    test('shows as a card that names nothing, on the board, in the list and in the embed', () => {
        expect(plan.split(`<p class="canvas-withheld-text">${NOT_PUBLISHED}</p>`)).toHaveLength(3)
        expect(journal.split(`<p class="canvas-withheld-text">${NOT_PUBLISHED}</p>`)).toHaveLength(
            2
        )
    })
})

describe('the page of a canvas', () => {
    test('a text card is Markdown, converted as the text of a note', () => {
        expect(plan).toContain('<mark>Marigolds</mark>')
        expect(plan).toContain('<div class="callout" data-callout="tip">')
        expect(plan).toContain('<li class="task-list-item" data-task-char="x">')
    })

    test('a link of a text card goes through the page step: a page, or plain text (business rule 5)', () => {
        expect(plan).toContain('<a href="/10+Garden/Mulch">Mulch</a>')
        expect(plan).toContain('<span class="not-published">Soil test results</span>')
        expect(plan).not.toContain('Soil+test+results')
    })

    test('a file card shows its note, a heading of a note, an image or a link to a file', () => {
        expect(plan).toContain('<a href="/10+Garden/Compost+basics">Compost basics</a>')
        // The card names the first heading of the note: it is a card of the note, with one title.
        expect(plan).not.toContain('Compost basics &gt; Compost basics')
        expect(plan).toContain('<p>A heap needs <strong>green</strong>')
        expect(plan).not.toContain('<h1>Compost basics</h1>')
        expect(plan).toContain('data-embed-of="/10+Garden/Watering+plan"')
        expect(plan).toContain(
            '<a href="/10+Garden/Watering+plan#summer">Watering plan &gt; Summer</a>'
        )
        expect(plan).not.toContain('Water one time a week')
        expect(plan).toMatch(/<img src="\/-\/attachments\/[0-9a-f]{64}\/Bed%20sketch\.svg"/u)
        expect(plan).toMatch(
            /<a href="\/-\/attachments\/[0-9a-f]{64}\/Seed%20list\.pdf">Seed list\.pdf<\/a>/u
        )
    })

    test('a link card is a plain link, never a frame', () => {
        expect(plan).toContain(
            '<a href="https://jsoncanvas.org/spec/1.0/" rel="noopener noreferrer">jsoncanvas.org</a>'
        )
        expect(plan).not.toContain('<iframe')
    })

    test('passes the policy of the pages of the site: no style attribute, no inline script', () => {
        for (const page of site.pages) {
            const code = inlineCodeOf(page.html, page.href)
            expect(code.scripts.size).toBe(0)
            expect(code.styles.size).toBe(0)
        }
    })
})

describe('the embed of a canvas in a note', () => {
    test('is the board of the canvas with a link to its page', () => {
        expect(journal).toContain(
            '<figure class="canvas canvas-embed" data-canvas data-canvas-title="Garden plan">'
        )
        expect(journal).toContain(
            '<a href="/10+Garden/Garden+plan.canvas">Open the canvas “Garden plan”</a>'
        )
        expect(journal).not.toContain('canvas-reading')
    })

    test('a link to a canvas leads to its page', () => {
        expect(journal).toContain('<a href="/10+Garden/Seed+swap.canvas">Seed swap.canvas</a>')
    })
})
