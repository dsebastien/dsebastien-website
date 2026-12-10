import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { brotliCompressSync } from 'node:zlib'
import type { Element, Root } from 'hast'
import { fromHtml } from 'hast-util-from-html'
import { select, selectAll } from 'hast-util-select'
import { toHtml } from 'hast-util-to-html'
import { toText } from 'hast-util-to-text'
import { canonicalPath } from '@dsebastien-website/resolver'
import { startServer, type Server } from '../../server/serve.ts'
import { oversizedPages, PAGE_BUDGET } from '../budgets.ts'
import { inlineCodeOf } from '../page-policy.ts'
import {
    FOLDER,
    INNER,
    POND,
    REMOVED_ID,
    SECRET,
    SHADOW_ID,
    SITE,
    buildEmbedAttackSite,
    type EmbedAttackSite
} from './embed-attack-fixture.ts'

// The attack review of issue 166 (the link and the embed of a canvas in a
// note, D16, point 11 of "The build"), on a built site: the vault and the
// stale store of `embed-attack-fixture.ts`. A test marked "FAILS on aeaea1a4"
// proves a failure; the others are guards. Invented names only.

const POND_PAGE = canonicalPath(`${POND}.md`)
const INNER_PAGE = canonicalPath(`${INNER}.md`)

let site: EmbedAttackSite | undefined
let outDir = ''
let exitCode = -1
let server: Server | undefined

beforeAll(async () => {
    const cache = join(SITE, '.cache')
    await mkdir(cache, { recursive: true })
    outDir = await mkdtemp(join(cache, 'embed-attack-'))
    const built = await buildEmbedAttackSite(outDir)
    site = built.site
    exitCode = built.exitCode
    if (exitCode === 0) {
        server = await startServer({
            dist: outDir,
            port: 0,
            attachments: site.stores.attachmentStorage
        })
    }
}, 600_000)

afterAll(async () => {
    await server?.stop()
    if (outDir !== '') await rm(outDir, { recursive: true, force: true })
    await site?.stores.remove()
})

let read: Promise<{ name: string; text: string }[]> | undefined

/** Every file of the output, and the text of each gzip file (the fragments of the search). */
function outputFiles(): Promise<{ name: string; text: string }[]> {
    read ??= (async () => {
        const files = (await readdir(outDir, { recursive: true, withFileTypes: true })).filter(
            (entry) => entry.isFile()
        )
        const result = []
        for (const entry of files) {
            const path = join(entry.parentPath, entry.name)
            const bytes = await Bun.file(path).bytes()
            const name = path.slice(outDir.length + 1).replaceAll('\\', '/')
            result.push({ name, text: new TextDecoder().decode(bytes) })
            if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
                result.push({
                    name: `${name} (gunzip)`,
                    text: new TextDecoder().decode(Bun.gunzipSync(bytes))
                })
            }
        }
        return result
    })()
    return read
}

async function pageOf(path: string): Promise<string> {
    if (server === undefined) throw new Error('the server does not run')
    const answer = await fetch(new URL(path, server.url))
    expect(answer.status).toBe(200)
    return await answer.text()
}

/** The note body of the page of a note of the folder of the review. */
async function bodyOf(name: string, folder = FOLDER): Promise<Root> {
    const page = fromHtml(await pageOf(canonicalPath(`${folder}/${name}.md`)))
    const body = select('[data-note-body]', page)
    if (body === undefined) throw new Error(`the page of ${name} has no note body`)
    return { type: 'root', children: [body] }
}

/** The description of a note page, as the share data has it too. */
async function descriptionOf(name: string): Promise<{ description: string; share: string }> {
    const page = fromHtml(await pageOf(canonicalPath(`${FOLDER}/${name}.md`)))
    const content = (query: string): string => {
        const value = select(query, page)?.properties['content']
        return typeof value === 'string' ? value : ''
    }
    return {
        description: content('meta[name="description"]'),
        share: content('meta[property="og:description"]')
    }
}

/** What each card of a board shows from far: its title, or a chip. In the order of the board. */
function cardsOf(svg: Element): string[] {
    return selectAll('[data-cv-card], [data-canvas-chip]', svg).map((node) =>
        node.properties['dataCanvasChip'] === undefined
            ? `card ${toText(select('[data-cv-far]', node) ?? node).trim()}`
            : `chip ${String(node.properties['x'])},${String(node.properties['y'])}`
    )
}

/** The words that no output may hold: the text and the ids of the canvases that the build does not show. */
const NEVER = [SECRET, SHADOW_ID, REMOVED_ID, 'Hidden note', 'Hidden+note', 'user@example']

/** The names of the canvases that no output shows, as an address. */
const ADDRESSES = [
    'Secret+pond',
    'Secret%20pond',
    'Locked+pond',
    'Upper+pond',
    'Removed+pond',
    'Nowhere+pond',
    'Elsewhere/Pond',
    'Elsewhere+Pond'
]

describe('attack 1: a canvas that this build does not show is plain text', () => {
    test('the build completes', () => {
        expect(exitCode).toBe(0)
    })

    test('no output holds the text, the id or the address of a canvas that the build does not show', async () => {
        const naming = (await outputFiles())
            .filter((file) => [...NEVER, ...ADDRESSES].some((mark) => file.text.includes(mark)))
            .map(
                (file) =>
                    `${file.name}: ${[...NEVER, ...ADDRESSES].filter((mark) => file.text.includes(mark)).join(', ')}`
            )
        expect(naming).toEqual([])
    }, 60_000)

    test('its name is only in the text that the author wrote: plain text on the page, the Markdown form, the search body and the description', async () => {
        const names = ['Secret pond', 'Locked pond', 'Upper pond', 'Removed pond', 'Nowhere pond']
        const hidden = await bodyOf('Hidden')
        expect(select('a, [data-cv-embed], svg', hidden)).toBeUndefined()
        expect(selectAll('.not-published', hidden).map((node) => toText(node))).toEqual([
            'Secret pond.canvas',
            'a hidden board',
            'Locked pond.canvas',
            'Upper pond.CANVAS',
            'Removed pond.canvas',
            'Nowhere pond.canvas',
            'Secret pond.canvas'
        ])
        const property = await bodyOf('Property link')
        expect(toText(property)).not.toContain('Secret pond')
        for (const file of await outputFiles()) {
            const found = names.filter((name) => file.text.includes(name))
            if (found.length === 0) continue
            if (file.name.startsWith('-/note/')) {
                // A note page shows the name only as the plain text of a link.
                const page = fromHtml(file.text)
                for (const node of selectAll('*', page)) {
                    const own = node.children
                        .filter((child) => child.type === 'text')
                        .map((child) => child.value)
                        .join('')
                    for (const name of found) {
                        if (!own.includes(name)) continue
                        const plain =
                            node.tagName === 'span' &&
                            Array.isArray(node.properties['className']) &&
                            node.properties['className'].includes('not-published')
                        expect(`${file.name} <${node.tagName}>: ${String(plain)}`).toBe(
                            `${file.name} <${node.tagName}>: true`
                        )
                    }
                }
                for (const attribute of selectAll(
                    '[title], [aria-label], [href], [content]',
                    page
                )) {
                    const values = ['title', 'ariaLabel', 'href', 'content'].map((key) =>
                        String(attribute.properties[key] ?? '')
                    )
                    for (const name of found) {
                        // The description is the text of the note (its plain text).
                        if (attribute.tagName === 'meta') continue
                        expect(
                            values.some((value) => value.includes(name)),
                            file.name
                        ).toBe(false)
                    }
                }
            }
        }
    }, 60_000)

    test('a canvas whose address a published note has gives no board: the link and the embed lead to the note', async () => {
        const forms = await bodyOf('Forms')
        const shadow = canonicalPath(`${FOLDER}/Shadow.canvas.md`)
        expect(
            selectAll('a', forms)
                .filter((node) => toText(node) === 'shadow link')
                .map((node) => node.properties['href'])
        ).toEqual([shadow])
        const embed = selectAll('[data-embed-of]', forms).map(
            (node) =>
                `${String(node.properties['dataEmbedOf'])}: ${toText(node).replace(/\s+/gu, ' ').trim()}`
        )
        expect(embed).toEqual([`${shadow}: Shadow.canvas A note with the name of a canvas.`])
    })

    test('two canvases of one name: a note beside the unpublished one shows the published one, and nothing of the other', async () => {
        const near = await bodyOf('Near', 'Elsewhere')
        const embeds = selectAll('[data-cv-embed]', near)
        expect(embeds).toHaveLength(1)
        expect(toHtml(near)).toContain(`href="${POND_PAGE}"`)
        expect(toHtml(near)).not.toContain(SECRET)
    })
})

describe('attack 2: the embed shows what the page of the canvas shows from far, and no more', () => {
    test('the embed and the board of the page have the same cards and the same chips, card by card', async () => {
        const id = (await site?.idOf(POND)) ?? ''
        const page = fromHtml(await Bun.file(join(outDir, '-', 'canvas', `${id}.html`)).text())
        const board = select('svg[data-cv-picture]', page)
        const embed = select('[data-cv-embed] svg', await bodyOf('Loop back'))
        if (board === undefined || embed === undefined) throw new Error('no board')
        expect(cardsOf(embed)).toEqual(cardsOf(board))
        // The six withheld cards: a note never selected, a note under a guard,
        // an unpublished canvas, a text card of its embed, a link with a user,
        // and the card of the stale store.
        expect(cardsOf(embed).filter((card) => card.startsWith('chip'))).toHaveLength(6)
        expect(toText(select('[data-cv-far]', embed) ?? embed)).toBe('The water')
    })

    test('no title, attribute or id of the embed holds anything of a withheld card', async () => {
        const html = toHtml(await bodyOf('Loop back'))
        for (const mark of [
            'Winter plan',
            'Shed inventory',
            'Locked Shed',
            'Secret pond',
            'Hidden note',
            'user@',
            'foreignObject',
            'data-cv-near',
            '<button',
            'type="radio"',
            'cv-list',
            '<script',
            'tabindex',
            // The skip link and the bar of the page of a canvas (issue 168).
            'Skip the board',
            'cv-bar',
            // The pictures of the page of a canvas (issue 170).
            'data-cv-pictures',
            'data-cv-menu',
            'data-cv-status',
            'Copy as PNG'
        ]) {
            expect(html).not.toContain(mark)
        }
    })

    // Issue 170: an embed has no menu of the pictures, and its note page loads no
    // script of the pictures (no script of the page names the file of that script).
    test('the note page of an embed names no script of the pictures', async () => {
        const chunk = (await outputFiles()).find((file) =>
            /^_astro\/export\.[\w-]+\.js$/u.test(file.name)
        )
        expect(chunk).toBeDefined()
        const name = chunk?.name.slice('_astro/'.length) ?? '-'
        const page = await pageOf(canonicalPath(`${FOLDER}/Loop back.md`))
        expect(page).toContain('data-cv-embed')
        expect(page).not.toContain(name)
        const scripts = [...page.matchAll(/<script[^>]* src="\/(_astro\/[^"]+)"/gu)].map(
            (match) => match[1]
        )
        expect(scripts.length).toBeGreaterThan(0)
        for (const file of await outputFiles()) {
            if (scripts.includes(file.name)) expect(file.text, file.name).not.toContain(name)
        }
    })
})

describe('attack 3: every way to write the link', () => {
    test('each form leads to the page of the canvas, the folder, the alias, the heading, a Markdown link, its encoded form and another case', async () => {
        const forms = await bodyOf('Forms')
        const links = selectAll('li', forms).map((item) => {
            const link = select('a', item)
            const href = link?.properties['href']
            return `${toText(item).split(':')[0] ?? ''}: ${typeof href === 'string' ? href : '-'}`
        })
        const odd = canonicalPath(`${FOLDER}/Lily & 'reed' 🌱.canvas.md`)
        expect(links).toEqual([
            `Wiki: ${POND_PAGE}`,
            `Alias: ${POND_PAGE}`,
            `Folder: ${POND_PAGE}`,
            `Part: ${POND_PAGE}`,
            `Markdown: ${POND_PAGE}`,
            `Angle: ${POND_PAGE}`,
            `Encoded folder: ${POND_PAGE}`,
            `Upper ending: ${POND_PAGE}`,
            `Odd: ${odd}`,
            `Odd embed: ${odd}`,
            `Twin note: ${canonicalPath(`${FOLDER}/Twin.md`)}`,
            `Twin canvas: ${canonicalPath(`${FOLDER}/Twin.canvas.md`)}`,
            `Shadow: ${canonicalPath(`${FOLDER}/Shadow.canvas.md`)}`,
            `Shadow embed: -`,
            `Sized: ${INNER_PAGE}`
        ])
    })

    test('a link of a property leads to the page; one to a hidden canvas is plain text', async () => {
        const page = fromHtml(await pageOf(canonicalPath(`${FOLDER}/Property link.md`)))
        const related = select('[data-property="related"] a', page)
        expect(related?.properties['href']).toBe(POND_PAGE)
        const hidden = select('[data-property="hidden"]', page)
        expect(hidden === undefined ? '' : toHtml(hidden)).not.toContain('<a ')
    })

    // FAILS on aeaea1a4: an embed in a heading or in bold text stays inside
    // it, so the page puts a block (a div and an svg) into an element that
    // holds phrasing content only (h2, strong): invalid HTML. A paragraph is
    // cut around the embed; a heading and the inline elements are not.
    test('an embed in a callout, a table cell, a quote, a footnote, a heading or bold text in a list item is never inside an element that holds text only', async () => {
        const places = await bodyOf('Places')
        const embeds = selectAll('[data-cv-embed]', places)
        // Point 11: in a callout, a quote, a table cell and a footnote it is
        // the board; in a heading and in bold text, a link to the page. The
        // section link of the heading (issue 221) leads to the heading itself.
        expect(embeds).toHaveLength(4)
        expect(
            selectAll('h2 a:not(.section-link), strong a', places).map(
                (node) => node.properties['href']
            )
        ).toEqual([INNER_PAGE, INNER_PAGE])
        const phrasing =
            /^(?:p|h[1-6]|span|strong|em|b|i|a|label|sup|sub|code|mark|del|s|q|small)$/u
        const wrong: string[] = []
        const visit = (node: Element, parents: string[]): void => {
            if (node.properties['dataCvEmbed'] !== undefined) {
                const bad = parents.filter((tag) => phrasing.test(tag))
                if (bad.length > 0) wrong.push(bad.join(' > '))
            }
            for (const child of node.children) {
                if (child.type === 'element') visit(child, [...parents, node.tagName])
            }
        }
        for (const child of places.children) if (child.type === 'element') visit(child, [])
        expect(wrong).toEqual([])
    })
})

describe('attack 4: depth and loops', () => {
    test('a note that embeds a note that embeds the canvas shows its board one time', async () => {
        const chain = await bodyOf('Chain A')
        expect(selectAll('[data-cv-embed]', chain)).toHaveLength(1)
        expect(select('[data-cv-embed] a', chain)?.properties['href']).toBe(POND_PAGE)
    })

    test('a card that embeds a canvas, and a card of a note that embeds the canvas back, are links on the page of the canvas', async () => {
        const id = (await site?.idOf(POND)) ?? ''
        const html = await Bun.file(join(outDir, '-', 'canvas', `${id}.html`)).text()
        expect(html).not.toContain('data-cv-embed')
        expect(html).toContain(`<a href="${INNER_PAGE}">Pond inner.canvas</a>`)
        // The whole note "Loop back" on a card: its embed of this canvas is a link.
        expect(html).toContain(`<a href="${POND_PAGE}">Pond map.canvas</a>`)
    })

    // FAILS on aeaea1a4: the ids of an embed (`e<n>-cv-bg-1`) are not checked
    // against the ids of the headings of the note page: a heading
    // `## e1-cv-bg-1` has the id `e1-cv-bg-1`, which the pattern of the first
    // embed has too. The page holds an id two times, and `url(#e1-cv-bg-1)`
    // can lead to the heading, not to the image behind the group.
    test('30 embeds of one canvas and headings named like their ids: no id two times on the page', async () => {
        const page = await pageOf(canonicalPath(`${FOLDER}/Thirty.md`))
        expect(page.split('data-cv-embed ').length - 1).toBe(30)
        const ids = [...page.matchAll(/\sid="([^"]*)"/gu)].map((match) => match[1] ?? '')
        const twice = ids.filter((id, index) => ids.indexOf(id) !== index)
        expect(twice).toEqual([])
    })
})

describe('attack 5: the outputs around a note with an embed', () => {
    // FAILS on aeaea1a4: the description (and the share data) reads the text of
    // every `li` with `toText`, also of the svg in it: an embed in a list item
    // gives the titles of the cards, the names of the groups, the labels of
    // the edges and "Not published" to the description of the note, glued
    // together ("The waterto the withheldskipsLiliesfloat hereNot published...").
    test('the description and the share data of a note read no text of an embed, also in a list item', async () => {
        for (const name of ['In list', 'Places']) {
            const { description, share } = await descriptionOf(name)
            for (const text of [description, share]) {
                for (const mark of [
                    'The water',
                    'Lilies',
                    'Not published',
                    'Inner',
                    'Open the canvas',
                    'skips'
                ]) {
                    expect(`${name}: ${text.includes(mark) ? mark : ''}`).toBe(`${name}: `)
                }
            }
        }
        // The indexes for agents give the description too.
        const llms = (await outputFiles())
            .filter((file) => file.name.endsWith('.txt'))
            .flatMap((file) => file.text.split('\n'))
            .filter((line) => line.includes('/In+list'))
        expect(llms.length).toBeGreaterThan(0)
        for (const line of llms) expect(line).not.toContain('Lilies')
    })

    test('the description of a note with the embed in its own paragraph reads only the note', async () => {
        expect((await descriptionOf('Loop back')).description).toBe('The loop starts here.')
    })

    test('the search body of the note does not read the cards of the embed', async () => {
        const fragments = (await outputFiles()).filter((file) =>
            file.name.endsWith('.pf_fragment (gunzip)')
        )
        const loop = fragments.find((file) =>
            file.text.includes(`"url":"${canonicalPath(`${FOLDER}/Loop back.md`)}"`)
        )
        expect(loop?.text).toContain('The loop starts here')
        for (const mark of ['Lilies', 'Not published', 'The water', 'Open the canvas']) {
            expect(loop?.text).not.toContain(mark)
        }
        const list = fragments.find((file) =>
            file.text.includes(`"url":"${canonicalPath(`${FOLDER}/In list.md`)}"`)
        )
        expect(list?.text).not.toContain('Lilies')
    })

    test('the Markdown form of the note keeps the text as the author wrote it', async () => {
        const markdown = await pageOf(`/-/md/${FOLDER.replaceAll(' ', '+')}/Loop+back.md`)
        expect(markdown).toEndWith('The loop starts here.\n\n![[Pond map.canvas]]\n')
    })

    test('the page of the canvas, the graph data and the title index name no note that embeds it', async () => {
        const id = (await site?.idOf(POND)) ?? ''
        const html = await Bun.file(join(outDir, '-', 'canvas', `${id}.html`)).text()
        for (const mark of ['Chain B', 'Chain+B', 'In list', 'In+list', 'Thirty']) {
            expect(html).not.toContain(mark)
        }
        const graph = (await outputFiles()).find((file) => file.name === '-/graph/data.json')
        expect(graph?.text).not.toContain('Pond map')
        expect(graph?.text).not.toContain('Pond+map')
    })
})

describe('attack 6: the page', () => {
    test('no style attribute and no inline script on a page with embeds', async () => {
        for (const name of ['Places', 'Thirty', 'Forms', 'Big']) {
            const page = await pageOf(canonicalPath(`${FOLDER}/${name}.md`))
            expect(() => inlineCodeOf(page)).not.toThrow()
            expect(page).not.toMatch(/<[^>]+\sstyle=/u)
            expect(page).not.toMatch(/\son[a-z]+=/u)
        }
    })

    test('the page of a note with a canvas of 400 cards: its size, and the warning of the build', async () => {
        const page = await pageOf(canonicalPath(`${FOLDER}/Big.md`))
        const raw = new TextEncoder().encode(page)
        const brotli = brotliCompressSync(raw).length
        const elements = selectAll('*', fromHtml(page)).length
        console.warn(
            `400 cards: ${String(raw.length)} bytes, ${String(brotli)} with Brotli, ${String(elements)} elements`
        )
        const oversized = (await oversizedPages(outDir)).map((one) => one.page)
        const big = `https://notes.dsebastien.net${canonicalPath(`${FOLDER}/Big.md`)}`
        expect(oversized.includes(big)).toBe(brotli > PAGE_BUDGET.htmlBrotli)
    }, 60_000)
})
