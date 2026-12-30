import { describe, expect, test } from 'bun:test'
import { runInNewContext } from 'node:vm'
import { MAIN_ID, headingFor, headingIds, oldAnchorScript, slugOf } from './anchors.ts'
import { EMBED_DEPTH, SitePages, type FileLink, type SiteNote } from './page.ts'

// The page step of a note (issue 45): the markup that Astro keeps, with each
// mark resolved in the state of the build. The marks come from the Markdown
// processor; `rendering.spec.ts` covers the whole path on the corpus.

/** A published note of a test, with its markup and the links of its manifest entry. */
function note(
    vaultPath: string,
    markup: string,
    links: Record<string, string> = {},
    files: Record<string, FileLink> = {}
): SiteNote {
    const name = vaultPath.replace(/\.md$/u, '').replaceAll(' ', '+')
    return {
        vaultPath,
        path: `/${name}`,
        markup,
        links: new Map(Object.entries(links)),
        files: new Map(Object.entries(files))
    }
}

/** The page of `Self.md`, with the given markup, among the other notes. */
function page(markup: string, links: Record<string, string> = {}, ...others: SiteNote[]): string {
    return new SitePages([note('Self.md', markup, links), ...others]).render('Self.md')
}

const BARREL = note(
    'Rain barrel.md',
    '<h1 id="rain-barrel">Rain barrel</h1>\n<p>Fill it in spring.</p>'
)
const LINKS = {
    'Rain barrel': 'Rain barrel.md',
    'Frost dates': 'Frost dates.md',
    'Deep': 'Deep.md'
}

describe('links of a page', () => {
    test('a mark whose target is published becomes a link to its canonical path', () => {
        expect(
            page(
                '<p>The <note-link data-link="Rain%20barrel">barrel</note-link>.</p>',
                LINKS,
                BARREL
            )
        ).toBe('<p>The <a href="/Rain+barrel">barrel</a>.</p>')
    })

    test('a mark whose target is not published becomes plain text in the style, with no address', () => {
        expect(
            page('<note-link data-link="Frost%20dates">Frost dates</note-link>', LINKS, BARREL)
        ).toBe('<span class="not-published">Frost dates</span>')
    })

    test('a mark whose link path has no target becomes plain text in the style', () => {
        expect(page('<note-link data-link="Nothing">Nothing</note-link>', LINKS, BARREL)).toBe(
            '<span class="not-published">Nothing</span>'
        )
    })

    test('every mark gets its own state, and the other markup stays', () => {
        expect(
            page(
                '<p><note-link data-link="Rain%20barrel">one</note-link> <em>and</em> <note-link data-link="Nothing">two</note-link></p>',
                LINKS,
                BARREL
            )
        ).toBe(
            '<p><a href="/Rain+barrel">one</a> <em>and</em> <span class="not-published">two</span></p>'
        )
    })

    test('a mark of raw HTML with a link path that cannot be decoded has no target, and the build goes on', () => {
        expect(page('<note-link data-link="%E0">raw</note-link>', LINKS, BARREL)).toBe(
            '<span class="not-published">raw</span>'
        )
    })

    test('the text of a mark can hold markup', () => {
        expect(
            page(
                '<note-link data-link="Rain%20barrel">the <em>big</em> barrel</note-link>',
                LINKS,
                BARREL
            )
        ).toBe('<a href="/Rain+barrel">the <em>big</em> barrel</a>')
    })
})

// A raw link of a note to an address of the site (issue 98): the markup makes
// it a mark with the address, and the page step asks the build where it leads.
describe('raw links to an address of the site', () => {
    const marks =
        '<p><note-link data-address="%2Fwiki%2FCompost%23Layers">heap</note-link> <note-link data-address="%2FGone">gone</note-link></p>'

    test('lead where the build says, or are plain text in the style', () => {
        const asked: string[] = []
        const pages = new SitePages([note('Self.md', marks)], {
            addressOf: (address) => {
                asked.push(address)
                return address.startsWith('/wiki/') ? '/Compost#Layers' : undefined
            }
        })
        expect(pages.render('Self.md')).toBe(
            '<p><a href="/Compost#Layers">heap</a> <span class="not-published">gone</span></p>'
        )
        expect(asked).toEqual(['/wiki/Compost#Layers', '/Gone'])
    })

    test('lead to the page of a published note with no other answer of the build', () => {
        expect(
            page(
                '<note-link data-address="%2FRain%2Bbarrel%23x">a</note-link> <note-link data-address="%2FCompost">b</note-link>',
                {},
                BARREL
            )
        ).toBe('<a href="/Rain+barrel#x">a</a> <span class="not-published">b</span>')
    })

    test('lead to the page of a published note with a query', () => {
        expect(
            page('<note-link data-address="%2FRain%2Bbarrel%3Fx%3D1">a</note-link>', {}, BARREL)
        ).toBe('<a href="/Rain+barrel?x=1">a</a>')
    })

    test('with an address that cannot be decoded are plain text', () => {
        expect(page('<note-link data-address="%E0">raw</note-link>', {}, BARREL)).toBe(
            '<span class="not-published">raw</span>'
        )
    })
})

describe('anchors of a page (URL-14)', () => {
    const GUIDE = note(
        'Guide.md',
        '<h1 id="guide">Guide</h1><h2 id="spring">Spring</h2><h3 id="tasks">Tasks</h3><h2 id="autumn">Autumn</h2><h3 id="autumn-tasks">Tasks</h3><p id="^shade">Shade.</p>'
    )
    const render = (markup: string): string => page(markup, { Guide: 'Guide.md' }, GUIDE)

    test('a link to a heading of another note leads to the id of that heading', () => {
        expect(render('<note-link data-link="Guide" data-fragment="Spring">x</note-link>')).toBe(
            '<a href="/Guide#spring">x</a>'
        )
    })

    test('a heading path leads to the heading under that parent, in any letter case and punctuation', () => {
        expect(
            render('<note-link data-link="Guide" data-fragment="autumn%23TASKS!">x</note-link>')
        ).toBe('<a href="/Guide#autumn-tasks">x</a>')
    })

    test('a link to a block leads to the id of the block', () => {
        expect(render('<note-link data-link="Guide" data-fragment="%5Eshade">x</note-link>')).toBe(
            '<a href="/Guide#%5Eshade">x</a>'
        )
    })

    test('a link to a heading or a block that the note does not have leads to the note', () => {
        expect(render('<note-link data-link="Guide" data-fragment="Winter">x</note-link>')).toBe(
            '<a href="/Guide">x</a>'
        )
        expect(render('<note-link data-link="Guide" data-fragment="%5Enone">x</note-link>')).toBe(
            '<a href="/Guide">x</a>'
        )
    })

    test('a link to a heading "Content" leads to its id, never to the main element of the page (issue 88)', () => {
        const [id] = headingIds([{ depth: 2, text: 'Content' }])
        expect(id).toBe('content-2')
        const guide = note('Guide.md', `<h2 id="${String(id)}">Content</h2>`)
        expect(
            page(
                '<p><note-link data-link="Guide" data-fragment="Content">Content</note-link></p>',
                { Guide: 'Guide.md' },
                guide
            )
        ).toBe('<p><a href="/Guide#content-2">Content</a></p>')
    })

    test('a link into the note itself leads to its heading, or is plain text when the heading is missing', () => {
        const markup =
            '<h2 id="harvest">Harvest</h2><p><note-link data-link="" data-fragment="Harvest">Harvest</note-link> <note-link data-link="" data-fragment="Gone">Gone</note-link></p>'
        expect(page(markup)).toBe(
            '<h2 id="harvest">Harvest</h2><p><a href="#harvest">Harvest</a> Gone</p>'
        )
    })

    test('a heading takes the slug of its text; a repeated one takes the slug of its parent, then a number', () => {
        expect(
            headingIds([
                { depth: 1, text: 'Garden: a Review' },
                { depth: 2, text: 'Spring' },
                { depth: 3, text: 'Tasks' },
                { depth: 2, text: 'Autumn' },
                { depth: 3, text: 'Tasks' },
                { depth: 3, text: 'Tasks' },
                { depth: 2, text: 'Légumes 🌱' }
            ])
        ).toEqual([
            'garden-a-review',
            'spring',
            'tasks',
            'autumn',
            'autumn-tasks',
            'autumn-tasks-2',
            'légumes'
        ])
        expect(slugOf('!!!')).toBe('section')
        expect(headingIds([{ depth: 2, text: 'Notes' }], new Set(['notes']))).toEqual(['notes-2'])
    })

    test('an old hash of the current site finds its heading: the text with + for a space, and Parent#Child', () => {
        const headings = [
            { depth: 2, text: 'Panels: a review', id: 'panels-a-review' },
            { depth: 2, text: 'Spring', id: 'spring' },
            { depth: 3, text: 'Tasks', id: 'tasks' },
            { depth: 2, text: 'Autumn', id: 'autumn' },
            { depth: 3, text: 'Tasks', id: 'autumn-tasks' }
        ]
        expect(headingFor(headings, 'panels+a+review')).toBe('panels-a-review')
        expect(headingFor(headings, 'Panels: a review')).toBe('panels-a-review')
        expect(headingFor(headings, 'Tasks')).toBe('tasks')
        expect(headingFor(headings, 'Autumn#Tasks')).toBe('autumn-tasks')
        expect(headingFor(headings, 'Winter')).toBeUndefined()
        expect(headingFor(headings, '')).toBeUndefined()
    })
})

describe('script of a note page for an old hash (URL-14)', () => {
    /** Runs the script on a page with these headings and this hash; returns where it went. */
    function run(hash: string): { scrolled: string | undefined; replaced: string | undefined } {
        let scrolled: string | undefined
        let replaced: string | undefined
        // The H1 of the title band (issue 47) is outside the note body: the
        // script finds it only through its own selector.
        // Its text is the title property, and `data-heading` keeps the text
        // of the H1 of the note, which the old hash names.
        const title = {
            tagName: 'H1',
            textContent: 'A journal of the garden',
            dataset: { heading: 'Garden journal' },
            id: 'garden-journal',
            scrollIntoView: () => {
                scrolled = 'garden-journal'
            }
        }
        const headings = [
            ['H2', 'Panels: a review', 'panels-a-review'],
            ['H2', 'Spring', 'spring'],
            ['H3', 'Tasks', 'tasks'],
            ['H2', 'Autumn', 'autumn'],
            ['H3', 'Tasks', 'autumn-tasks'],
            ['H2', 'Content', 'content-2']
        ].map(([tagName, textContent, id]) => ({
            tagName,
            textContent,
            id,
            scrollIntoView: () => {
                scrolled = id
            }
        }))
        // The main element of the frame of the page, which is no heading.
        const main = { id: MAIN_ID }
        runInNewContext(oldAnchorScript, {
            location: { hash },
            document: {
                getElementById: (id: string) =>
                    [main, title, ...headings].find((element) => element.id === id) ?? null,
                querySelectorAll: (selector: string) =>
                    selector.includes('[data-note-title]') ? [title, ...headings] : headings,
                getElementsByName: (name: string) =>
                    name === 'user-content-top'
                        ? [
                              {
                                  scrollIntoView: () => {
                                      scrolled = name
                                  }
                              }
                          ]
                        : []
            },
            history: {
                replaceState: (_state: unknown, _title: string, url: string) => {
                    replaced = url
                }
            },
            addEventListener: () => undefined
        })
        return { scrolled, replaced }
    }

    test('an old hash goes to its heading, and the address takes the new id', () => {
        expect(run('#panels+a+review')).toEqual({
            scrolled: 'panels-a-review',
            replaced: '#panels-a-review'
        })
        expect(run('#Panels:%20a%20review')).toEqual({
            scrolled: 'panels-a-review',
            replaced: '#panels-a-review'
        })
        expect(run('#Autumn#Tasks')).toEqual({
            scrolled: 'autumn-tasks',
            replaced: '#autumn-tasks'
        })
        expect(run('#Garden+journal')).toEqual({
            scrolled: 'garden-journal',
            replaced: '#garden-journal'
        })
        // A heading "Content" has no id of the frame of the page (issue 88).
        expect(run('#Content')).toEqual({ scrolled: 'content-2', replaced: '#content-2' })
        // An anchor of raw HTML (`<a name="top">`) has the prefix of the allow list.
        expect(run('#top')).toEqual({ scrolled: 'user-content-top', replaced: undefined })
    })

    test('a hash that is an id, an unknown hash and no hash change nothing', () => {
        expect(run('#autumn-tasks')).toEqual({ scrolled: undefined, replaced: undefined })
        expect(run('#Winter')).toEqual({ scrolled: undefined, replaced: undefined })
        expect(run('')).toEqual({ scrolled: undefined, replaced: undefined })
    })
})

describe('embeds of notes (REN-01)', () => {
    test('an embed of a published note shows the note, with its own links in their state and no id', () => {
        const compost = note(
            'Compost.md',
            '<h1 id="compost">Compost</h1><p>Turn it. <note-link data-link="Rain%20barrel">Water</note-link> <note-link data-link="Draft">Draft</note-link></p>',
            { 'Rain barrel': 'Rain barrel.md', 'Draft': 'Draft.md' }
        )
        expect(
            page(
                '<p><note-link data-link="Compost" data-embed="">Compost</note-link></p>',
                { Compost: 'Compost.md' },
                compost,
                BARREL
            )
        ).toBe(
            '<div class="note-embed" data-embed-of="/Compost"><h2>Compost</h2><p>Turn it. <a href="/Rain+barrel">Water</a> <span class="not-published">Draft</span></p></div>'
        )
    })

    test('an embed of a heading shows its section, up to the next heading of its level or above', () => {
        const guide = note(
            'Guide.md',
            '<h2 id="a">A</h2><p>one</p><h3 id="b">B</h3><p>two</p><h2 id="c">C</h2><p>three</p>'
        )
        expect(
            page(
                '<note-link data-link="Guide" data-fragment="A" data-embed="">x</note-link>',
                { Guide: 'Guide.md' },
                guide
            )
        ).toBe(
            '<div class="note-embed" data-embed-of="/Guide"><h3>A</h3><p>one</p><h4>B</h4><p>two</p></div>'
        )
    })

    test('an embed of a block shows that block only; a list item stays in a list', () => {
        const guide = note(
            'Guide.md',
            '<p id="^one">One.</p><ul><li id="^two">Two.</li><li>Three.</li></ul>'
        )
        const render = (fragment: string): string =>
            page(
                `<note-link data-link="Guide" data-fragment="${fragment}" data-embed="">x</note-link>`,
                { Guide: 'Guide.md' },
                guide
            )
        expect(render('%5Eone')).toBe(
            '<div class="note-embed" data-embed-of="/Guide"><p>One.</p></div>'
        )
        expect(render('%5Etwo')).toBe(
            '<div class="note-embed" data-embed-of="/Guide"><ul><li>Two.</li></ul></div>'
        )
    })

    test('an embed of a heading or a block that the note does not have is a link to the note', () => {
        const guide = note('Guide.md', '<p>Text.</p>')
        expect(
            page(
                '<note-link data-link="Guide" data-fragment="%5Enone" data-embed="">Guide</note-link>',
                { Guide: 'Guide.md' },
                guide
            )
        ).toBe('<a href="/Guide">Guide</a>')
    })

    test('an embed of a note that is not published is plain text in the style', () => {
        expect(
            page(
                '<note-link data-link="Frost%20dates" data-embed="">Frost dates</note-link>',
                LINKS
            )
        ).toBe('<span class="not-published">Frost dates</span>')
    })

    test('two notes that embed each other show each text once: the embed that closes the cycle is a link', () => {
        const one = note(
            'One.md',
            '<p>First text.</p><p><note-link data-link="Two" data-embed="">Two</note-link></p>',
            { Two: 'Two.md' }
        )
        const two = note(
            'Two.md',
            '<p>Second text.</p><p><note-link data-link="One" data-embed="">One</note-link></p>',
            { One: 'One.md' }
        )
        expect(new SitePages([one, two]).render('One.md')).toBe(
            '<p>First text.</p><div class="note-embed" data-embed-of="/Two"><p>Second text.</p><p><a href="/One">One</a></p></div>'
        )
    })

    test('a link into the embedded note itself, and a footnote of it, lead to that note, not to the page', () => {
        const other = note(
            'Other.md',
            '<h2 id="other">Other</h2><p><note-link data-link="" data-fragment="Other">Other</note-link><sup><a href="#user-content-fn-1">1</a></sup></p>'
        )
        expect(
            page(
                '<note-link data-link="Other" data-embed="">Other</note-link>',
                { Other: 'Other.md' },
                other
            )
        ).toBe(
            '<div class="note-embed" data-embed-of="/Other"><h3>Other</h3><p><a href="/Other#other">Other</a><sup><a href="/Other#user-content-fn-1">1</a></sup></p></div>'
        )
    })

    test('an embed inside a paragraph splits it: a paragraph never holds a block', () => {
        const other = note('Other.md', '<p>Inner.</p>')
        expect(
            page(
                '<p>Before <note-link data-link="Other" data-embed="">Other</note-link> after.</p>',
                { Other: 'Other.md' },
                other
            )
        ).toBe(
            '<p>Before </p><div class="note-embed" data-embed-of="/Other"><p>Inner.</p></div><p> after.</p>'
        )
    })

    test('embeds on lines that follow each other leave no line break and no empty paragraph', () => {
        const other = note('Other.md', '<p>Inner.</p>')
        const embed = '<note-link data-link="Other" data-embed="">Other</note-link>'
        expect(
            page(
                `<p>Line1<br>\n${embed}<br>\n${embed}<br>\nLine3</p>`,
                { Other: 'Other.md' },
                other
            )
        ).toBe(
            '<p>Line1</p><div class="note-embed" data-embed-of="/Other"><p>Inner.</p></div><div class="note-embed" data-embed-of="/Other"><p>Inner.</p></div><p>Line3</p>'
        )
    })

    test('a split paragraph keeps its block id on its first piece only', () => {
        const other = note('Other.md', '<p>Inner.</p>')
        expect(
            page(
                '<p id="^blk">Before <note-link data-link="Other" data-embed="">Other</note-link> after</p>',
                { Other: 'Other.md' },
                other
            )
        ).toBe(
            '<p id="^blk">Before </p><div class="note-embed" data-embed-of="/Other"><p>Inner.</p></div><p> after</p>'
        )
    })

    test('an embed inside bold text is lifted out of the paragraph, and the bold text is cut around it', () => {
        const other = note('Other.md', '<p>Inner.</p>')
        expect(
            page(
                '<p>A <strong>bold <note-link data-link="Other" data-embed="">Other</note-link> x</strong> b</p>',
                { Other: 'Other.md' },
                other
            )
        ).toBe(
            '<p>A <strong>bold </strong></p><div class="note-embed" data-embed-of="/Other"><p>Inner.</p></div><p><strong> x</strong> b</p>'
        )
    })

    test('a diagram in an embed keeps its own ids and its title, apart from a diagram of the page', () => {
        const svg = (title: string): string =>
            `<figure class="diagram"><svg class="pele" aria-labelledby="diagram-1-title"><title id="diagram-1-title">${title}</title><rect fill="url(#diagram-1-grad)"></rect><linearGradient id="diagram-1-grad"></linearGradient></svg></figure>`
        const other = note('Other.md', svg('Embedded'))
        const html = page(
            `${svg('Host')}<note-link data-link="Other" data-embed="">Other</note-link>`,
            { Other: 'Other.md' },
            other
        )
        const ids = [...html.matchAll(/ id="([^"]+)"/gu)].map(([, id]) => id)
        expect(new Set(ids).size).toBe(ids.length)
        expect(ids).toHaveLength(4)
        const embedded = html.slice(html.indexOf('note-embed'))
        const label = /aria-labelledby="([^"]+)"/u.exec(embedded)?.[1] ?? ''
        expect(embedded).toContain(`<title id="${label}">Embedded</title>`)
        expect(embedded).toMatch(/fill="url\(#(e1-diagram-1-grad)\)".*id="\1"/u)
    })

    test('a note that embeds itself shows a link to itself', () => {
        const self = note(
            'Self.md',
            '<p>Text.</p><p><note-link data-link="Self" data-embed="">Self</note-link></p>',
            { Self: 'Self.md' }
        )
        expect(new SitePages([self]).render('Self.md')).toBe(
            '<p>Text.</p><p><a href="/Self">Self</a></p>'
        )
    })

    test('a chain of embeds stops at the depth limit with a link', () => {
        const chain = Array.from({ length: EMBED_DEPTH + 2 }, (_, index) =>
            note(
                `N${String(index)}.md`,
                `<p>Text ${String(index)}.</p><p><note-link data-link="N${String(index + 1)}" data-embed="">N${String(index + 1)}</note-link></p>`,
                {
                    [`N${String(index + 1)}`]: `N${String(index + 1)}.md`
                }
            )
        )
        const html = new SitePages(chain).render('N0.md')
        for (let index = 0; index < EMBED_DEPTH; index += 1) {
            expect(html).toContain(`Text ${String(index)}.`)
        }
        expect(html).not.toContain(`Text ${String(EMBED_DEPTH)}.`)
        expect(html).toContain(`<a href="/N${String(EMBED_DEPTH)}">N${String(EMBED_DEPTH)}</a>`)
    })
})

describe('links and embeds of a canvas (issue 166, D16)', () => {
    /** A board as the page of a canvas draws it: one pattern of an image behind a group. */
    const BOARD =
        '<svg viewBox="0 0 10 10" width="100%" class="block w-full overflow-hidden text-muted" role="group" aria-label="The board of Beds"><pattern id="cv-bg-1"></pattern><rect fill="url(#cv-bg-1)"></rect></svg>'
    const EMBED = (prefix: string): string =>
        `<div class="rounded-card border border-border" data-cv-embed data-pagefind-ignore><svg viewBox="0 0 10 10" width="100%" class="block w-full overflow-hidden text-muted" role="group" aria-label="The board of Beds"><pattern id="${prefix}cv-bg-1"></pattern><rect fill="url(#${prefix}cv-bg-1)"></rect></svg><div class="border-t border-border px-3 py-1"><a href="/Beds.canvas">Open the canvas</a></div></div>`
    const asked: [string, string][] = []
    /** The published canvases of the test: `Beds.canvas`, with its board; `Plain.canvas`, with none (a card). */
    const canvasOf = (
        from: string,
        linkPath: string
    ): { path: string; board?: string } | undefined => {
        asked.push([from, linkPath])
        if (linkPath === 'Beds.canvas') return { path: '/Beds.canvas', board: BOARD }
        if (linkPath === 'Plain.canvas') return { path: '/Plain.canvas' }
        return undefined
    }
    const pages = (...notes: SiteNote[]): SitePages => new SitePages(notes, { canvasOf })

    test('a link to a published canvas leads to its page, without the heading', () => {
        const html = pages(
            note(
                'Self.md',
                '<p>See <note-link data-link="Beds.canvas" data-fragment="North">the beds</note-link>.</p>'
            )
        ).render('Self.md')
        expect(html).toBe('<p>See <a href="/Beds.canvas">the beds</a>.</p>')
    })

    test('an embed of a published canvas is its board with a link to its page, out of its paragraph', () => {
        const html = pages(
            note(
                'Self.md',
                '<p>Before<br>\n<note-link data-link="Beds.canvas" data-embed="">Beds.canvas</note-link>\nafter</p>'
            )
        ).render('Self.md')
        expect(html).toBe(`<p>Before</p>${EMBED('e1.')}<p>
after</p>`)
    })

    test('two embeds of one canvas put no id two times on the page', () => {
        const mark =
            '<p><note-link data-link="Beds.canvas" data-embed="">Beds.canvas</note-link></p>'
        const html = pages(note('Self.md', `${mark}${mark}`)).render('Self.md')
        expect(html).toBe(`${EMBED('e1.')}${EMBED('e2.')}`)
    })

    test('a canvas that the build does not show, and a link without the option, are plain text', () => {
        const markup =
            '<p><note-link data-link="Private.canvas" data-embed="">Private.canvas</note-link> <note-link data-link="Private.canvas">plans</note-link></p>'
        const shown =
            '<p><span class="not-published">Private.canvas</span> <span class="not-published">plans</span></p>'
        expect(pages(note('Self.md', markup)).render('Self.md')).toBe(shown)
        expect(
            new SitePages([
                note('Self.md', '<p><note-link data-link="Beds.canvas">beds</note-link></p>')
            ]).render('Self.md')
        ).toBe('<p><span class="not-published">beds</span></p>')
    })

    test('a link path of the links of the note is a note: a note that is not published stays plain text', () => {
        const html = pages(
            note('Self.md', '<p><note-link data-link="Beds.canvas">beds</note-link></p>', {
                'Beds.canvas': 'Beds.canvas.md'
            })
        ).render('Self.md')
        expect(html).toBe('<p><span class="not-published">beds</span></p>')
    })

    test('a canvas with no board (in a card of a canvas) is a link, never a board', () => {
        const html = pages(
            note(
                'Self.md',
                '<p><note-link data-link="Plain.canvas" data-embed="">Plain.canvas</note-link></p>'
            )
        ).render('Self.md')
        expect(html).toBe('<p><a href="/Plain.canvas">Plain.canvas</a></p>')
    })

    test('the link path is resolved from the note that holds it, also in an embed of a note', () => {
        asked.length = 0
        pages(
            note('Self.md', '<p><note-link data-link="Inner" data-embed="">Inner</note-link></p>', {
                Inner: 'Folder/Inner.md'
            }),
            note(
                'Folder/Inner.md',
                '<p><note-link data-link="Beds.canvas" data-embed="">Beds.canvas</note-link></p>'
            )
        ).render('Self.md')
        expect(asked).toEqual([['Folder/Inner.md', 'Beds.canvas']])
    })

    test('an embed of a canvas counts in the depth limit of embeds: past it, a link', () => {
        const chain = Array.from({ length: EMBED_DEPTH }, (_, index) =>
            note(
                `N${String(index)}.md`,
                `<p><note-link data-link="Beds.canvas" data-embed="">Beds.canvas</note-link></p>${
                    index + 1 < EMBED_DEPTH
                        ? `<p><note-link data-link="N${String(index + 1)}" data-embed="">N</note-link></p>`
                        : ''
                }`,
                { [`N${String(index + 1)}`]: `N${String(index + 1)}.md` }
            )
        )
        const html = pages(...chain).render('N0.md')
        expect(html.match(/data-cv-embed/gu)).toHaveLength(EMBED_DEPTH - 1)
        expect(html).toContain('<a href="/Beds.canvas">Beds.canvas</a>')
    })

    // After the attack review of issue 166: HTML allows no block (a div and
    // an svg) in an element that holds text only.
    test('an embed in an element that holds text only is a link to the page; in a block it is the board', () => {
        const mark = '<note-link data-link="Beds.canvas" data-embed="">Beds.canvas</note-link>'
        const link = '<a href="/Beds.canvas">Beds.canvas</a>'
        const html = pages(
            note(
                'Self.md',
                `<h2 id="look">Look ${mark}</h2><ul><li><strong>${mark}</strong></li><li>${mark}</li></ul><p>A <em>${mark}</em> here</p><blockquote>${mark}</blockquote><table><thead><tr><th>${mark}</th></tr></thead><tbody><tr><td>${mark}</td></tr></tbody></table>`
            )
        ).render('Self.md')
        expect(html).toBe(
            `<h2 id="look">Look ${link}</h2><ul><li><strong>${link}</strong></li><li>${EMBED('e1.')}</li></ul><p>A <em>${link}</em> here</p><blockquote>${EMBED('e2.')}</blockquote><table><thead><tr><th>${link}</th></tr></thead><tbody><tr><td>${EMBED('e3.')}</td></tr></tbody></table>`
        )
    })

    test('no heading takes the id of a board: its ids hold a full stop, which no heading id has', () => {
        const html = pages(
            note(
                'Self.md',
                '<h2 id="e1-cv-bg-1">e1-cv-bg-1</h2><p><note-link data-link="Beds.canvas" data-embed="">Beds.canvas</note-link></p>'
            )
        ).render('Self.md')
        const ids = [...html.matchAll(/\sid="([^"]*)"/gu)].map((match) => match[1])
        expect(ids).toEqual(['e1-cv-bg-1', 'e1.cv-bg-1'])
    })

    test('the outline and the count of own words read no word of a board', () => {
        const mark = '<note-link data-link="Beds.canvas" data-embed="">Beds.canvas</note-link>'
        const site = pages(
            note(
                'Self.md',
                `<h2 id="a">A ${mark}</h2><ul><li>One two ${mark}</li></ul><h2 id="b">B</h2><p>Two</p><h2 id="c">C</h2><p>Three</p>`
            )
        )
        expect(site.page('Self.md').outline?.map((item) => item.text)).toEqual([
            'A Beds.canvas',
            'B',
            'C'
        ])
        // One, two, Two, Three.
        expect(site.ownWords('Self.md')).toBe(4)
    })

    test('a link of a property to a published canvas leads to its page', () => {
        const site = pages(note('Self.md', '<p>Text.</p>'))
        expect(site.linkOf('Self.md', 'Beds.canvas', 'North')).toBe('/Beds.canvas')
        expect(site.linkOf('Self.md', 'Private.canvas', '')).toBeUndefined()
    })
})

describe('link cards (CARD-01 to CARD-09)', () => {
    const NOTES = { 'Rain barrel': 'Rain barrel.md', 'Draft': 'Draft.md' }
    const card = (inner: string): string => `<link-card>${inner}</link-card>`

    test('a card to another site shows its title and the name of the site, with no request to it', () => {
        expect(
            page(
                '<link-cards><link-card data-url="https://www.garden.example/soil">Soil</link-card></link-cards>'
            )
        ).toBe(
            '<div class="link-cards"><div class="link-card"><a class="link-card-link" href="https://www.garden.example/soil"><span class="link-card-title">Soil</span><span class="link-card-source">garden.example</span></a></div></div>'
        )
    })

    test('a card of a published note leads to it; one of a note that is not published is plain text; one with no target goes', () => {
        const html = page(
            `<link-cards>${card('<note-link data-link="Rain%20barrel">The barrel</note-link>')}${card('<note-link data-link="Draft">Draft</note-link>')}${card('<note-link data-link="Missing">Missing</note-link>')}</link-cards>`,
            NOTES,
            BARREL
        )
        expect(html).toBe(
            '<div class="link-cards"><div class="link-card"><a class="link-card-link" href="/Rain+barrel"><span class="link-card-title">The barrel</span></a></div><div class="link-card"><span class="not-published">Draft</span></div></div>'
        )
    })

    test('a card whose address is not http or https is dropped: no script and no data address', () => {
        for (const url of [
            'javascript:alert(1)',
            'JavaScript:alert(1)',
            'data:text/html,x',
            'vbscript:x',
            '//garden.example/x',
            'garden.md'
        ]) {
            expect(
                page(
                    `<link-cards><link-card data-url="${encodeURI(url)}">x</link-card></link-cards>`
                )
            ).toBe('')
        }
        expect(
            page(
                '<link-cards><link-card data-url="javascript://youtube.com/%0Aalert(3)" data-video="">x</link-card></link-cards>'
            )
        ).toBe('')
    })

    test('a video card leads to https only', () => {
        expect(
            page(
                '<link-cards><link-card data-url="http://www.youtube.com/watch?v=a" data-video="">v</link-card></link-cards>'
            )
        ).toBe('')
        expect(
            page(
                '<link-cards><link-card data-url="https://www.youtube.com/watch?v=a" data-video="">v</link-card></link-cards>'
            )
        ).toContain('href="https://www.youtube.com/watch?v=a"')
    })

    test('a card of a note leads to its heading; a card of an attachment leads to the file', () => {
        const guide = note('Guide.md', '<h2 id="spring">Spring</h2>')
        const self = note(
            'Self.md',
            `<link-cards>${card('<note-link data-link="Guide" data-fragment="Spring">Guide</note-link>')}${card('<note-link data-link="map.pdf">The map</note-link>')}</link-cards>`,
            { Guide: 'Guide.md' },
            { 'map.pdf': { url: '/-/attachments/k/map.pdf', name: 'map.pdf' } }
        )
        const html = new SitePages([self, guide]).render('Self.md')
        expect(html).toContain('href="/Guide#spring"')
        expect(html).toContain('href="/-/attachments/k/map.pdf"')
    })

    const IMAGE = { path: `/-/link-previews/${'a'.repeat(64)}.webp`, width: 320, height: 168 }
    const STILL = { path: `/-/link-previews/${'b'.repeat(64)}.webp`, width: 480, height: 270 }

    test('a card with a stored preview shows its image from the host of the notes (CARD-06)', () => {
        const self = note(
            'Self.md',
            '<link-cards><link-card data-url="https://garden.example/soil#top">Soil</link-card><link-card data-url="https://garden.example/tools">Tools</link-card></link-cards>'
        )
        const pages = new SitePages([self], {
            previewOf: (target) =>
                target.url === 'https://garden.example/soil#top' && !target.video
                    ? { image: IMAGE }
                    : {}
        })
        expect(pages.render('Self.md')).toBe(
            `<div class="link-cards"><div class="link-card link-card-with-image"><a class="link-card-link" href="https://garden.example/soil#top"><span class="link-card-title">Soil</span><span class="link-card-source">garden.example</span><img class="link-card-image" src="${IMAGE.path}" alt="" width="320" height="168" loading="lazy" decoding="async"></a></div><div class="link-card"><a class="link-card-link" href="https://garden.example/tools"><span class="link-card-title">Tools</span><span class="link-card-source">garden.example</span></a></div></div>`
        )
    })

    test('the build asks for the preview of each card to another site, and of no other card', () => {
        const self = note(
            'Self.md',
            `<link-cards><link-card data-url="https://garden.example/soil">Soil</link-card><link-card data-url="javascript:alert(1)">x</link-card><link-card data-url="https://www.youtube.com/watch?v=GardenTour1" data-video="">Tour</link-card>${card('<note-link data-link="Rain%20barrel">The barrel</note-link>')}</link-cards>`,
            NOTES
        )
        expect(new SitePages([self, BARREL]).cardTargets()).toEqual([
            { url: 'https://garden.example/soil', video: false },
            { url: 'https://www.youtube.com/watch?v=GardenTour1', video: true }
        ])
    })

    test('a video card shows a local image and a title, and names the video for the player (CARD-09)', () => {
        const url = 'https://www.youtube.com/watch?v=GardenTour1&t=30'
        const self = note(
            'Self.md',
            `<link-cards><link-card data-url="${url.replace('&', '&#x26;')}" data-video="">${url.replace('&', '&#x26;')}</link-card></link-cards>`
        )
        const pages = new SitePages([self], {
            previewOf: () => ({ image: STILL, title: 'A tour of the garden' })
        })
        const body = pages.page('Self.md')
        expect(body.html).toBe(
            `<div class="link-cards"><div class="link-card link-card-video link-card-with-image" data-video-id="GardenTour1" data-video-start="30"><a class="link-card-link" href="https://www.youtube.com/watch?v=GardenTour1&#x26;t=30"><img class="link-card-poster" src="${STILL.path}" alt="" width="480" height="270" decoding="async" fetchpriority="high"><span class="link-card-play" aria-hidden="true"></span><span class="link-card-title">A tour of the garden</span><span class="link-card-source">YouTube</span></a></div></div>`
        )
        expect(body.videos).toBe(true)
        // The title that the note writes wins over the fetched one.
        const titled = note(
            'Self.md',
            '<link-cards><link-card data-url="https://youtu.be/GardenTour1" data-video="">Our tour</link-card></link-cards>'
        )
        expect(
            new SitePages([titled], { previewOf: () => ({ title: 'Fetched' }) }).render('Self.md')
        ).toContain('<span class="link-card-title">Our tour</span>')
    })

    test('a video card with no id of YouTube is a link, with nothing for the player', () => {
        const body = new SitePages([
            note(
                'Self.md',
                '<link-cards><link-card data-url="https://www.youtube.com/watch?v=a" data-video="">v</link-card></link-cards>'
            )
        ]).page('Self.md')
        expect(body.html).not.toContain('data-video-id')
        expect(body.videos).toBeUndefined()
        expect(
            new SitePages([note('Self.md', '<p>Text.</p>')]).page('Self.md').videos
        ).toBeUndefined()
    })

    test('a note card shows the label of its link, else the title of the note, and the description (CARD-03)', () => {
        const thyme = note('Thyme.md', '<h1 id="thyme">Thyme</h1>')
        const self = note(
            'Self.md',
            `<link-cards><link-card data-label=""><note-link data-link="Rain%20barrel">The barrel</note-link></link-card>${card('<note-link data-link="Thyme">thyme</note-link>')}</link-cards>`,
            { ...NOTES, Thyme: 'Thyme.md' }
        )
        const pages = new SitePages([self, BARREL, thyme], {
            noteCardOf: (vaultPath) =>
                vaultPath === 'Rain barrel.md'
                    ? { title: 'Rain barrel', description: 'How to keep rain water.' }
                    : { title: 'Thyme' }
        })
        expect(pages.render('Self.md')).toBe(
            '<div class="link-cards"><div class="link-card"><a class="link-card-link" href="/Rain+barrel"><span class="link-card-title">The barrel</span><span class="link-card-description">How to keep rain water.</span></a></div><div class="link-card"><a class="link-card-link" href="/Thyme"><span class="link-card-title">Thyme</span></a></div></div>'
        )
    })

    test('a block where no card can show is removed whole (CARD-05)', () => {
        expect(
            page(
                `<p>Before.</p><link-cards>${card('<note-link data-link="Missing">Secret</note-link>')}</link-cards>`,
                NOTES
            )
        ).toBe('<p>Before.</p>')
    })
})

// The attachments of a note (issue 35): the manifest entry says to which file
// each link leads, with its hashed URL and the size of an image.
describe('attachments of a page', () => {
    const KEY = 'a9526809f9da4f3a083bceb07247ac2633b41de1ddf9cad8d37e0a518b550a33'
    const FILES: Record<string, FileLink> = {
        'garden-plan.png': {
            url: `/-/attachments/${KEY}/garden-plan.png`,
            name: 'garden-plan.png',
            width: 16,
            height: 12
        },
        'plan.svg': { url: `/-/attachments/${KEY}/plan.svg`, name: 'plan.svg' },
        'pond.mp4': { url: `/-/attachments/${KEY}/pond.mp4`, name: 'pond.mp4' },
        'frogs.MP3': { url: `/-/attachments/${KEY}/frogs.MP3`, name: 'frogs.MP3' },
        'map.pdf': { url: `/-/attachments/${KEY}/map.pdf`, name: 'map.pdf' }
    }
    const render = (markup: string): string =>
        new SitePages([note('Self.md', markup, {}, FILES)]).render('Self.md')

    test('an embed of an image becomes an image with its width and its height', () => {
        expect(
            render(
                '<p><note-link data-link="garden-plan.png" data-embed="">garden-plan.png</note-link></p>'
            )
        ).toBe(
            `<p><img src="/-/attachments/${KEY}/garden-plan.png" alt="garden-plan.png" width="16" height="12" loading="lazy" decoding="async"></p>`
        )
    })

    test('an embed with a width keeps the shape of the image; a Markdown image takes the size after the bar', () => {
        expect(render('<note-link data-link="garden-plan.png" data-embed="">300</note-link>')).toBe(
            `<img src="/-/attachments/${KEY}/garden-plan.png" alt="garden-plan.png" width="300" height="225" loading="lazy" decoding="async">`
        )
        expect(
            render('<note-link data-link="garden-plan.png" data-embed="">40x10</note-link>')
        ).toContain('width="40" height="10"')
        expect(
            render('<note-link data-link="garden-plan.png" data-embed="">The plan|120</note-link>')
        ).toContain('alt="The plan" width="120" height="90"')
    })

    // Issue 87, PERF-25: the browser takes the variant that fits the screen.
    test('an image with variants offers them in WebP, with the size that it takes on the page', () => {
        const files: Record<string, FileLink> = {
            'cover.jpg': {
                url: `/-/attachments/${KEY}/cover.jpg`,
                name: 'cover.jpg',
                width: 1000,
                height: 1500
            }
        }
        const html = (shown: string): string =>
            new SitePages([
                note(
                    'Self.md',
                    `<note-link data-link="cover.jpg" data-embed="">${shown}</note-link>`,
                    {},
                    files
                )
            ]).render('Self.md')
        const variants = `/-/attachments/${KEY}/w480-1/cover.jpg.webp 480w, /-/attachments/${KEY}/w800-1/cover.jpg.webp 800w, /-/attachments/${KEY}/w1200-1/cover.jpg.webp 1000w`
        expect(html('cover.jpg')).toBe(
            `<img src="/-/attachments/${KEY}/cover.jpg" srcset="${variants}" sizes="(min-width: 688px) 656px, calc(100vw - 2rem)" alt="cover.jpg" width="1000" height="1500" loading="lazy" decoding="async">`
        )
        // An image shown smaller takes that size on a wide screen.
        expect(html('300')).toContain(
            `srcset="${variants}" sizes="(min-width: 332px) 300px, calc(100vw - 2rem)" alt="cover.jpg" width="300" height="450"`
        )
        // An image of no variant: a small one, an SVG, one of no known size.
        expect(
            render('<note-link data-link="garden-plan.png" data-embed="">x</note-link>')
        ).not.toContain('srcset')
    })

    test('an image whose size is not known has no width and no height', () => {
        expect(render('<note-link data-link="plan.svg" data-embed="">A plan</note-link>')).toBe(
            `<img src="/-/attachments/${KEY}/plan.svg" alt="A plan" loading="lazy" decoding="async">`
        )
    })

    test('the text of an image is its alternative text, without markup, with its quotes escaped', () => {
        expect(
            render(
                '<note-link data-link="garden-plan.png" data-embed="">the "<em>new</em>" plan</note-link>'
            )
        ).toContain('alt="the &#x22;new&#x22; plan"')
    })

    test('an embed of a video and of a sound gets the player of the browser', () => {
        expect(render('<note-link data-link="pond.mp4" data-embed="">pond.mp4</note-link>')).toBe(
            `<video src="/-/attachments/${KEY}/pond.mp4" controls preload="metadata"></video>`
        )
        expect(render('<note-link data-link="frogs.MP3" data-embed="">frogs.MP3</note-link>')).toBe(
            `<audio src="/-/attachments/${KEY}/frogs.MP3" controls preload="metadata"></audio>`
        )
    })

    test('an embed of another file, and a link to a file, become a link to the file', () => {
        expect(render('<note-link data-link="map.pdf" data-embed="">map.pdf</note-link>')).toBe(
            `<a href="/-/attachments/${KEY}/map.pdf">map.pdf</a>`
        )
        expect(render('<note-link data-link="garden-plan.png">the plan</note-link>')).toBe(
            `<a href="/-/attachments/${KEY}/garden-plan.png">the plan</a>`
        )
    })

    test('an image inside a link to a file is an image inside one link', () => {
        expect(
            render(
                '<note-link data-link="map.pdf"><note-link data-link="garden-plan.png" data-embed="">The plan</note-link></note-link>'
            )
        ).toBe(
            `<a href="/-/attachments/${KEY}/map.pdf"><img src="/-/attachments/${KEY}/garden-plan.png" alt="The plan" width="16" height="12" loading="lazy" decoding="async"></a>`
        )
    })

    test('an embed of a file that is not an attachment is plain text in the style', () => {
        expect(
            render('<note-link data-link="shed-key.png" data-embed="">shed-key.png</note-link>')
        ).toBe('<span class="not-published">shed-key.png</span>')
    })
})

// The page of a note (issue 47): its body, with the H1 at its top taken out
// for the title band (R58), and the first image loaded at once (PERF-25).
describe('page of a note', () => {
    const KEY = 'a9526809f9da4f3a083bceb07247ac2633b41de1ddf9cad8d37e0a518b550a33'
    const FILES: Record<string, FileLink> = {
        'cover.png': {
            url: `/-/attachments/${KEY}/cover.png`,
            name: 'cover.png',
            width: 4,
            height: 3
        },
        'bed.png': { url: `/-/attachments/${KEY}/bed.png`, name: 'bed.png', width: 4, height: 3 }
    }
    const pageOf = (markup: string, ...others: SiteNote[]): ReturnType<SitePages['page']> =>
        new SitePages([note('Self.md', markup, LINKS, FILES), ...others]).page('Self.md')
    /** The section link of a heading (issue 221). */
    const LINK = (href: string, text: string): string =>
        `<a class="section-link" href="#${href}" aria-label="Link to the section ${text}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg></a>`
    /** The last word of a heading with its section link. */
    const linked = (href: string, word: string, text = word): string =>
        `<span class="section-link-end">${word}${LINK(href, text)}</span>`
    const image = (name: string): string =>
        `<note-link data-link="${name}" data-embed="">${name}</note-link>`

    test('takes the H1 at the top of the note out of the body, with its text and its id', () => {
        expect(pageOf('\n<h1 id="compost">Compost <em>basics</em></h1>\n<p>Turn it.</p>')).toEqual({
            heading: { text: 'Compost basics', id: 'compost' },
            html: '\n\n<p>Turn it.</p>'
        })
    })

    test('keeps an H1 that is not at the top, and a first heading of another level', () => {
        expect(pageOf('<p>Intro.</p>\n<h1 id="later">Later</h1><p>Text.</p>')).toEqual({
            html: `<p>Intro.</p>\n<h1 id="later">${linked('later', 'Later')}</h1><p>Text.</p>`,
            sectionLinks: true
        })
        expect(pageOf('<h2 id="part">Part</h2><p>Text.</p>')).toEqual({
            html: `<h2 id="part">${linked('part', 'Part')}</h2><p>Text.</p>`,
            sectionLinks: true
        })
    })

    // Issue 221: each heading of the note itself ends with a plain link to its
    // id, glued to its last word, and adds no text to the heading.
    test('ends each heading of the note with a link to its section, glued to its last word', () => {
        const page = pageOf(
            '<h1 id="self">Self</h1><h2 id="soil-and-water">Soil and water</h2><h3 id="clay">Clay <em>beds</em></h3><h4 id="sur-lîle">Sur l’île </h4><h5 id="empty"></h5><p>Text.</p>'
        )

        expect(page.sectionLinks).toBe(true)
        expect(page.html).toBe(
            `<h2 id="soil-and-water">Soil and ${linked('soil-and-water', 'water', 'Soil and water')}</h2>` +
                `<h3 id="clay">Clay <em>beds</em>${LINK('clay', 'Clay beds')}</h3>` +
                `<h4 id="sur-lîle">Sur ${linked('sur-l%C3%AEle', 'l’île', 'Sur l’île')}</h4>` +
                `<h5 id="empty">${LINK('empty', '')}</h5><p>Text.</p>`
        )
        const outlined = pageOf(
            '<h2 id="a">A</h2><p>One</p><h2 id="b">B</h2><h3 id="c">C c</h3><p>Two</p>'
        )
        expect(outlined.outline).toEqual([
            { depth: 0, text: 'A', id: 'a' },
            { depth: 0, text: 'B', id: 'b' },
            { depth: 1, text: 'C c', id: 'c' }
        ])
    })

    test('gives no link to a heading of an embed, of a quote or of a callout, or with no id', () => {
        const guide = note('Guide.md', '<h1 id="guide">Guide</h1><h2 id="spring">Spring</h2>')
        const page = pageOf(
            '<p><note-link data-link="Guide" data-embed="">Guide</note-link></p><blockquote><h2 id="quoted">Quoted</h2></blockquote><h2>No id</h2>',
            guide
        )

        expect(page.html).not.toContain('section-link')
        expect(page.sectionLinks).toBeUndefined()
    })

    // The embeds hold no H1 (R58): the headings of an embed go one level down
    // per depth of the embed.
    test('gives the headings of an embedded note one level less, so the page has no H1 in its body', () => {
        const deep = note(
            'Deep.md',
            '<h1 id="deep">Deep</h1>\n<h5 id="five">Five</h5>\n<p>Text</p>\n<h6 id="six">Six</h6>\n<p><note-link data-link="Rain%20barrel" data-embed="">Rain barrel</note-link></p>',
            LINKS
        )
        const html = pageOf(
            '<p><note-link data-link="Deep" data-embed="">Deep</note-link></p>',
            deep,
            BARREL
        ).html

        expect(html).not.toContain('<h1')
        expect(html).toContain('<h2>Deep</h2>')
        expect(html).toContain('<h6>Five</h6>')
        expect(html).toContain('<h6>Six</h6>')
        // An embed inside an embed goes one level further down.
        expect(html).toContain('<h3>Rain barrel</h3>')
    })

    test('loads the first image at once with a high priority, and the others lazily', () => {
        expect(pageOf(`<p>${image('cover.png')}</p>\n<p>${image('bed.png')}</p>`).html).toBe(
            `<p><img src="/-/attachments/${KEY}/cover.png" alt="cover.png" width="4" height="3" decoding="async" fetchpriority="high"></p>\n` +
                `<p><img src="/-/attachments/${KEY}/bed.png" alt="bed.png" width="4" height="3" loading="lazy" decoding="async"></p>`
        )
    })

    test('gives the priority to an image of raw HTML too, when it comes first', () => {
        expect(pageOf('<p><img src="/a.png" alt="A"></p>').html).toBe(
            '<p><img src="/a.png" alt="A" fetchpriority="high"></p>'
        )
    })

    test('does not change what the page step gives to an embed of the note', () => {
        const pages = new SitePages([note('Self.md', '<h1 id="self">Self</h1>', LINKS, FILES)])
        pages.page('Self.md')

        expect(pages.render('Self.md')).toBe('<h1 id="self">Self</h1>')
    })
})

// The outline of a note page (issue 48, PAGE-04, R59): the headings of levels
// 1 to 3 of the note itself, from three headings.
describe('outline of a page', () => {
    const outlineOf = (markup: string, ...others: SiteNote[]): unknown =>
        new SitePages([note('Self.md', markup, LINKS), ...others]).page('Self.md').outline

    test('lists the headings of levels 1 to 3 with their ids, and their depth below the highest level', () => {
        expect(
            outlineOf(
                '<h1 id="self">Self</h1><h2 id="soil">Soil <em>and</em> water</h2><h3 id="clay">Clay</h3><h4 id="deep">Deep</h4><p>One</p><h2 id="light">Light</h2><p>Two</p>'
            )
        ).toEqual([
            { depth: 0, text: 'Soil and water', id: 'soil' },
            { depth: 1, text: 'Clay', id: 'clay' },
            { depth: 0, text: 'Light', id: 'light' }
        ])
    })

    test('an item holds no number of a footnote', () => {
        expect(
            outlineOf(
                '<h2 id="soil1">Soil<sup><a href="#fn-1" data-footnote-ref="">1</a></sup> and water</h2><p>One</p><h2 id="b">B</h2><p>Two</p><h2 id="c">C</h2><p>Three</p>'
            )
        ).toEqual([
            { depth: 0, text: 'Soil and water', id: 'soil1' },
            { depth: 0, text: 'B', id: 'b' },
            { depth: 0, text: 'C', id: 'c' }
        ])
    })

    test('a note with fewer than three headings has no outline', () => {
        expect(
            outlineOf('<h1 id="self">Self</h1><h2 id="soil">Soil</h2><h2 id="light">Light</h2>')
        ).toBeUndefined()
    })

    test('the H1 of the title band is no item, and a later H1 is one', () => {
        expect(
            outlineOf(
                '<h1 id="self">Self</h1><h1 id="part-one">Part one</h1><h2 id="soil">Soil</h2><p>One</p><h1 id="part-two">Part two</h1><p>Two</p>'
            )
        ).toEqual([
            { depth: 0, text: 'Part one', id: 'part-one' },
            { depth: 1, text: 'Soil', id: 'soil' },
            { depth: 0, text: 'Part two', id: 'part-two' }
        ])
    })

    test('the headings of an embed, of a quote and of a callout are no items', () => {
        const guide = note(
            'Guide.md',
            '<h1 id="guide">Guide</h1><h2 id="spring">Spring</h2><h2 id="summer">Summer</h2><h2 id="autumn">Autumn</h2>'
        )

        expect(
            outlineOf(
                '<h2 id="one">One</h2><p><note-link data-link="Guide" data-embed="">Guide</note-link></p><blockquote><h2 id="quoted">Quoted</h2></blockquote><h2 id="two">Two</h2>',
                guide
            )
        ).toBeUndefined()
    })

    // Issue 297, PAGE-15: the page and the outline read the same headings.
    test('an empty section is no item and does not show', () => {
        const page = new SitePages([
            note(
                'Self.md',
                '<h1 id="self">Self</h1><h2 id="a">A</h2><p>One</p><h2 id="quotes">Quotes</h2><ul><li></li></ul><h2 id="b">B</h2><p>Two</p><h2 id="c">C</h2><p>Three</p><h2 id="related">Related</h2>',
                LINKS
            )
        ]).page('Self.md')
        expect(page.outline?.map((item) => item.text)).toEqual(['A', 'B', 'C'])
        expect(page.html).not.toContain('Quotes')
        expect(page.html).not.toContain('Related')
    })
})

// The link of a property (issue 48, PAGE-02): where a link path of a note
// leads to, in the state of the build.
describe('link of a property', () => {
    const KEY = 'a9526809f9da4f3a083bceb07247ac2633b41de1ddf9cad8d37e0a518b550a33'
    const pages = new SitePages([
        note(
            'Self.md',
            '<h1 id="self">Self</h1><h2 id="soil">Soil</h2>',
            { ...LINKS, 'Barrel alias': 'Rain barrel.md' },
            { 'cover.png': { url: `/-/attachments/${KEY}/cover.png`, name: 'cover.png' } }
        ),
        note(
            'Rain barrel.md',
            '<h1 id="rain-barrel">Rain barrel</h1><h2 id="cleaning">Cleaning</h2><p id="^full">Full.</p>'
        )
    ])

    test('leads to the page of a published note, with the id of its heading or of its block', () => {
        expect(pages.linkOf('Self.md', 'Rain barrel', '')).toBe('/Rain+barrel')
        expect(pages.linkOf('Self.md', 'Barrel alias', 'CLEANING')).toBe('/Rain+barrel#cleaning')
        expect(pages.linkOf('Self.md', 'Rain barrel', '^full')).toBe('/Rain+barrel#%5Efull')
        expect(pages.linkOf('Self.md', 'Rain barrel', 'No such heading')).toBe('/Rain+barrel')
    })

    test('leads nowhere for a note that is not published, and for a link path with no target', () => {
        expect(pages.linkOf('Self.md', 'Frost dates', '')).toBeUndefined()
        expect(pages.linkOf('Self.md', 'Nothing', '')).toBeUndefined()
    })

    test('leads to the hashed URL of an attachment', () => {
        expect(pages.linkOf('Self.md', 'cover.png', '')).toBe(`/-/attachments/${KEY}/cover.png`)
    })

    test('leads to a heading of the note itself, and nowhere when the note has no such heading', () => {
        expect(pages.linkOf('Self.md', '', 'Soil')).toBe('#soil')
        expect(pages.linkOf('Self.md', '', 'Water')).toBeUndefined()
    })
})

// The H1 at the top of a note (IDX-03): the display title of a note in a list
// reads it, with no page made.
describe('first heading of a note', () => {
    test('is the H1 at the top of the note, as the title band of its page shows it', () => {
        const pages = new SitePages([
            note('Self.md', '\n<h1 id="compost">Compost <em>basics</em></h1>\n<p>Turn it.</p>'),
            note('Plain.md', '<p>Intro.</p><h1 id="later">Later</h1>')
        ])

        expect(pages.heading('Self.md')).toEqual({ text: 'Compost basics', id: 'compost' })
        expect(pages.heading('Plain.md')).toBeUndefined()
    })

    // The title of a note in a list is the title of its own page: both read
    // the H1 that the page step takes out of the body.
    test('is the H1 that the page takes out, also after a block of link cards that cannot show', () => {
        const hidden =
            '<link-cards><link-card data-url="ftp://garden.example/x">x</link-card></link-cards>\n<h1 id="real">Real title</h1><p>Text.</p>'
        const shown =
            '<link-cards><link-card data-url="https://garden.example/x">x</link-card></link-cards>\n<h1 id="real">Real title</h1><p>Text.</p>'
        const pages = new SitePages([note('Hidden.md', hidden), note('Shown.md', shown)])

        expect(pages.page('Hidden.md').heading).toEqual({ text: 'Real title', id: 'real' })
        expect(pages.heading('Hidden.md')).toEqual(pages.page('Hidden.md').heading)
        expect(pages.page('Shown.md').heading).toBeUndefined()
        expect(pages.heading('Shown.md')).toBeUndefined()
    })

    test('holds no number of a footnote', () => {
        const pages = new SitePages([
            note(
                'Self.md',
                '<h1 id="compost1">Compost<sup><a href="#fn-1" data-footnote-ref="">1</a></sup></h1><p>Text.</p>'
            )
        ])

        expect(pages.heading('Self.md')).toEqual({ text: 'Compost', id: 'compost1' })
        expect(pages.page('Self.md').heading).toEqual({ text: 'Compost', id: 'compost1' })
    })

    // The title band, the lists and `data-heading` read one text (issue 93):
    // an embed in the H1 gives its text as the note writes it, not what the
    // page step shows (an image, or the whole embedded note).
    test('gives the text of an embed as the note writes it, the same for the page and the lists', () => {
        const pages = new SitePages([
            note(
                'Image.md',
                '<h1 id="iconpng-title"><note-link data-link="icon.png" data-embed="">icon.png</note-link> Title</h1><p>Text.</p>',
                {},
                { 'icon.png': { url: '/-/attachments/k/icon.png', name: 'icon.png' } }
            ),
            note(
                'Whole.md',
                '<h1 id="rain-barrel"><note-link data-link="Rain%20barrel" data-embed="">Rain barrel</note-link></h1><p>Text.</p>',
                LINKS
            ),
            BARREL
        ])

        for (const [vaultPath, text, id] of [
            ['Image.md', 'icon.png Title', 'iconpng-title'],
            ['Whole.md', 'Rain barrel', 'rain-barrel']
        ] as const) {
            expect(pages.heading(vaultPath)).toEqual({ text, id })
            expect(pages.page(vaultPath).heading).toEqual({ text, id })
        }
    })

    // An old hash of the site of today names the H1 by its text in the vault,
    // `![[icon.png]] Title` (URL-14): the text of `data-heading` reaches it.
    test('is the text that an old hash of the H1 reaches', () => {
        const pages = new SitePages([
            note(
                'Image.md',
                '<h1 id="iconpng-title"><note-link data-link="icon.png" data-embed="">icon.png</note-link> Title</h1>',
                {},
                { 'icon.png': { url: '/-/attachments/k/icon.png', name: 'icon.png' } }
            )
        ])
        const heading = pages.page('Image.md').heading
        const headings = [{ depth: 1, text: heading?.text ?? '', id: heading?.id ?? '' }]

        expect(headingFor(headings, '![[icon.png]] Title')).toBe('iconpng-title')
        expect(headingFor(headings, 'icon.png+Title')).toBe('iconpng-title')
    })
})

// The backlinks of a note (issue 48, PAGE-03, MOD-06): the published notes
// that link to it, each with the sentence around its links.
describe('backlinks of a note', () => {
    const mark = (linkPath: string, shown = linkPath, more = ''): string =>
        `<note-link data-link="${encodeURIComponent(linkPath)}"${more}>${shown}</note-link>`
    const BARREL_LINKS = { 'Rain barrel': 'Rain barrel.md', 'Water butt': 'Rain barrel.md' }

    test('lists each note that links to the note, with the sentence around the link', () => {
        const pages = new SitePages([
            BARREL,
            note(
                'Drip.md',
                `<p>Lines first. It takes water from the ${mark('Rain barrel', 'barrel')} by the shed. Done.</p>`,
                BARREL_LINKS
            ),
            note('Compost.md', '<p>No link here.</p>', BARREL_LINKS)
        ])

        expect(pages.backlinks('Rain barrel.md')).toEqual([
            {
                vaultPath: 'Drip.md',
                path: '/Drip',
                contexts: [
                    { before: 'It takes water from the ', link: 'barrel', after: ' by the shed.' }
                ]
            }
        ])
        expect(pages.backlinks('Drip.md')).toEqual([])
    })

    test('a sentence with two links to the note shows one time, with its first link marked', () => {
        const pages = new SitePages([
            BARREL,
            note(
                'Drip.md',
                `<p>Compare ${mark('Rain barrel')} and ${mark('Water butt', 'its other name')}. Then ${mark('Rain barrel')}.</p>`,
                BARREL_LINKS
            )
        ])

        expect(pages.backlinks('Rain barrel.md')[0]?.contexts).toEqual([
            { before: 'Compare ', link: 'Rain barrel', after: ' and its other name.' },
            { before: 'Then ', link: 'Rain barrel', after: '.' }
        ])
    })

    test('a long sentence with two links shows one time too, though each link cuts it at its own place', () => {
        const words = (word: string): string => Array.from({ length: 60 }, () => word).join(' ')
        const pages = new SitePages([
            BARREL,
            note(
                'Drip.md',
                `<p>${words('soil')} ${mark('Rain barrel')} ${words('leaf')} ${mark('Rain barrel')} ${words('root')}.</p>`,
                BARREL_LINKS
            )
        ])

        expect(pages.backlinks('Rain barrel.md')[0]?.contexts).toHaveLength(1)
        // The sentence is not a part of what the page gets.
        expect(Object.keys(pages.backlinks('Rain barrel.md')[0]?.contexts[0] ?? {})).toEqual([
            'before',
            'link',
            'after'
        ])
    })

    test('a note is one backlink with a sentence per link: three at most, each one time', () => {
        const pages = new SitePages([
            BARREL,
            note(
                'Drip.md',
                [
                    `<p>One ${mark('Rain barrel')}.</p>`,
                    `<p>One ${mark('Rain barrel')}.</p>`,
                    `<p>Two ${mark('Water butt')}.</p>`,
                    `<p>Three ${mark('Rain barrel')}.</p>`,
                    `<p>Four ${mark('Rain barrel')}.</p>`
                ].join(''),
                BARREL_LINKS
            )
        ])

        expect(pages.backlinks('Rain barrel.md')).toEqual([
            {
                vaultPath: 'Drip.md',
                path: '/Drip',
                contexts: [
                    { before: 'One ', link: 'Rain barrel', after: '.' },
                    { before: 'Two ', link: 'Water butt', after: '.' },
                    { before: 'Three ', link: 'Rain barrel', after: '.' }
                ]
            }
        ])
    })

    // Issue 299 (R213): a sentence that is only the link says nothing.
    test('a sentence with only the link, its punctuation or a symbol is no sentence of the backlink', () => {
        const pages = new SitePages([
            BARREL,
            note(
                'Index.md',
                [
                    `<ul><li>${mark('Rain barrel')}</li><li>→ «${mark('Water butt', 'the butt')}» 🌱…</li></ul>`,
                    `<h2>${mark('Rain barrel', 'the barrel')}!</h2>`
                ].join(''),
                BARREL_LINKS
            )
        ])

        expect(pages.backlinks('Rain barrel.md')).toEqual([
            { vaultPath: 'Index.md', path: '/Index', contexts: [] }
        ])
    })

    test('a backlink keeps its real sentences, also after three links that stand alone', () => {
        const pages = new SitePages([
            BARREL,
            note(
                'Index.md',
                [
                    `<p>${mark('Rain barrel')}</p>`,
                    `<p>${mark('Rain barrel', 'one')}</p>`,
                    `<p>${mark('Rain barrel', 'two')}</p>`,
                    `<p>Water: ${mark('Rain barrel')}</p>`,
                    `<p>${mark('Rain barrel')} (2)</p>`
                ].join(''),
                BARREL_LINKS
            )
        ])

        // A label before the link and a number after it are text.
        expect(pages.backlinks('Rain barrel.md')[0]?.contexts).toEqual([
            { before: 'Water: ', link: 'Rain barrel', after: '' },
            { before: '', link: 'Rain barrel', after: ' (2)' }
        ])
    })

    test('an embed and a link to a heading are backlinks of the note', () => {
        const pages = new SitePages([
            BARREL,
            note('Embed.md', `<p>${mark('Rain barrel', 'Rain barrel', ' data-embed=""')}</p>`, {
                ...BARREL_LINKS
            }),
            note(
                'Heading.md',
                `<p>See ${mark('Rain barrel', 'the cleaning', ' data-fragment="Cleaning"')}.</p>`,
                BARREL_LINKS
            )
        ])

        expect(pages.backlinks('Rain barrel.md').map((backlink) => backlink.vaultPath)).toEqual([
            'Embed.md',
            'Heading.md'
        ])
    })

    test('a link of a property is a backlink, with the name of the property as its context', () => {
        const pages = new SitePages([
            BARREL,
            {
                ...note('Film.md', `<p>Also ${mark('Rain barrel')} here.</p>`, BARREL_LINKS),
                propertyLinks: [
                    { name: 'Seen At', linkPath: 'Rain barrel', text: 'the barrel' },
                    { name: 'Directors', linkPath: 'Nobody', text: 'Nobody' }
                ]
            }
        ])

        expect(pages.backlinks('Rain barrel.md')).toEqual([
            {
                vaultPath: 'Film.md',
                path: '/Film',
                contexts: [
                    { before: 'Also ', link: 'Rain barrel', after: ' here.' },
                    { before: 'Seen At: ', link: 'the barrel', after: '' }
                ]
            }
        ])
    })

    test('a note is no backlink of itself, and a link of an embedded note is no link of the note that embeds it', () => {
        const pages = new SitePages([
            note('Rain barrel.md', `<p>Me: ${mark('Rain barrel')}.</p>`, BARREL_LINKS),
            note('Inner.md', `<p>To the ${mark('Rain barrel')}.</p>`, BARREL_LINKS),
            note('Outer.md', `<p>${mark('Inner', 'Inner', ' data-embed=""')}</p>`, {
                Inner: 'Inner.md'
            })
        ])

        expect(pages.backlinks('Rain barrel.md').map((backlink) => backlink.vaultPath)).toEqual([
            'Inner.md'
        ])
        expect(pages.backlinks('Inner.md').map((backlink) => backlink.vaultPath)).toEqual([
            'Outer.md'
        ])
    })

    test('a link to an attachment, to a note that is not published or with no target is no backlink', () => {
        const pages = new SitePages([
            BARREL,
            note(
                'Drip.md',
                `<p>${mark('Rain barrel')} ${mark('Frost dates')} ${mark('Nothing')}</p>`,
                { ...LINKS },
                {
                    'Rain barrel': {
                        url: '/-/attachments/x/rain-barrel.pdf',
                        name: 'Rain barrel.pdf'
                    }
                }
            )
        ])

        expect(pages.backlinks('Rain barrel.md')).toEqual([])
    })

    test('the backlinks are in the order of the notes of the build', () => {
        const pages = new SitePages([
            note('Zinnia.md', `<p>${mark('Rain barrel')}</p>`, BARREL_LINKS),
            BARREL,
            note('Aster.md', `<p>${mark('Rain barrel')}</p>`, BARREL_LINKS)
        ])

        expect(pages.backlinks('Rain barrel.md').map((backlink) => backlink.vaultPath)).toEqual([
            'Zinnia.md',
            'Aster.md'
        ])
    })

    test('is refused for a note that is not published', () => {
        expect(() => new SitePages([BARREL]).backlinks('Frost dates.md')).toThrow('not published')
    })
})

describe('own words of a note (R116)', () => {
    test('counts the words of the text, links included, but not its headings and its embeds', () => {
        const pages = new SitePages([
            note(
                'Self.md',
                [
                    '<h1 id="self">Self with a long heading</h1>',
                    '<h2 id="notes">Notes</h2>',
                    '<p>Water the <note-link data-link="Rain%20barrel">rain barrel</note-link> now.</p>',
                    '<p><note-link data-link="plan.png" data-embed="">a garden plan</note-link></p>',
                    '<ul><li>one, two</li></ul>'
                ].join('\n'),
                LINKS
            ),
            BARREL
        ])
        // "Water the rain barrel now." and "one, two": 7 words.
        expect(pages.ownWords('Self.md')).toBe(7)
        // With a limit, it stops counting there: a stub needs no more.
        expect(pages.ownWords('Self.md', 3)).toBe(3)
    })

    test('counts each Han, Kana and Hangul word of a text with no spaces', () => {
        const pages = new SitePages([
            note(
                'Self.md',
                '<h1 id="self">Self</h1><p>日本の庭は静かです。</p><p>정원은 조용합니다</p>'
            )
        ])
        // 日本 の 庭 は 静か です, and 정원은 조용합니다: 5 words at least, so no stub.
        expect(pages.ownWords('Self.md')).toBeGreaterThanOrEqual(5)
    })

    test('does not count code, math and diagrams', () => {
        const pages = new SitePages([
            note(
                'Self.md',
                [
                    '<p>Two words <code>and inline code here</code></p>',
                    '<pre><code>const a = 1 + 2 + three + four</code></pre>',
                    '<p><math><mi>x</mi><mo>=</mo><mi>y</mi><mi>z</mi><mi>w</mi></math></p>',
                    '<div class="mermaid"><svg><text>a b c d e f</text></svg></div>'
                ].join('\n')
            )
        ])
        expect(pages.ownWords('Self.md')).toBe(2)
    })

    test('a note with only a heading and an image has no words of its own', () => {
        const pages = new SitePages([
            note(
                'Self.md',
                '<h1 id="self">Self</h1>\n<p><note-link data-link="cover.jpg" data-embed="">cover</note-link></p>\n<h2 id="notes">Notes</h2>'
            )
        ])
        expect(pages.ownWords('Self.md')).toBe(0)
    })
})

// The notes that the text of a map of content links to (issue 299, PAGE-09).
describe('links of the text of a note', () => {
    const mark = (linkPath: string, more = ''): string =>
        `<note-link data-link="${encodeURIComponent(linkPath)}"${more}>${linkPath}</note-link>`

    test('are the published notes, each one time, in the order of the text', () => {
        const pages = new SitePages([
            note(
                'Map.md',
                [
                    `<h2>${mark('Zinnia')}</h2>`,
                    `<ul><li>${mark('Aster')}</li><li>${mark('Aster', ' data-fragment="Care"')}</li></ul>`,
                    `<p>${mark('Embed', ' data-embed=""')} ${mark('Zinnia')}</p>`
                ].join(''),
                { Zinnia: 'Zinnia.md', Aster: 'Aster.md', Embed: 'Embed.md' }
            ),
            ...['Zinnia', 'Aster', 'Embed'].map((name) => note(`${name}.md`, '<p>Text.</p>'))
        ])

        expect(pages.textLinks('Map.md')).toEqual(['Zinnia.md', 'Aster.md', 'Embed.md'])
    })

    test('hold no link of a property, no attachment, no note that is not published and not the note itself', () => {
        const pages = new SitePages([
            {
                ...note(
                    'Map.md',
                    `<p>${mark('Map')} ${mark('Frost dates')} ${mark('Nobody')} ${mark('Plan')}</p>`,
                    { 'Map': 'Map.md', 'Aster': 'Aster.md', 'Frost dates': 'Frost dates.md' },
                    { Plan: { url: '/-/attachments/x/plan.pdf', name: 'plan.pdf' } }
                ),
                propertyLinks: [{ name: 'Up', linkPath: 'Aster', text: 'Aster' }]
            },
            note('Aster.md', '<p>Text.</p>')
        ])

        expect(pages.textLinks('Map.md')).toEqual([])
        expect(() => pages.textLinks('Frost dates.md')).toThrow('not published')
    })
})
