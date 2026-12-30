import { describe, expect, test } from 'bun:test'
import type { Page } from 'playwright-core'
import {
    SEARCH_PATH,
    canonicalPath,
    folderPath,
    otherNotesPath,
    recentPath,
    tagPagePath
} from '@dsebastien-website/resolver'
import { BUDGET_SAMPLE } from '@dsebastien-website/testing'
import { MOBILE_RULES } from './mobile-rules.ts'
import {
    GRAPH_NOTE,
    LIST_FOLDER,
    WIDE,
    describeFindings,
    markCanvasRows,
    namedPhone,
    onPhones,
    openSheet,
    phone,
    phoneSite,
    siteAndChrome,
    still,
    usePhoneSite,
    visit
} from './mobile-phones.ts'

// The mobile rules on the long titles of the lists of the built fixture site
// (issue 185). The phones and the site: `mobile-phones.ts`.
usePhoneSite()

/**
 * Asks for the full text in the palette (issue 275) and waits for it: it draws
 * every row again.
 */
async function askForText(page: Page): Promise<void> {
    await page.getByRole('option', { name: 'Search in the text of the notes' }).tap()
    await page
        .locator('.palette-status')
        .filter({ hasText: 'with these words in the text' })
        .waitFor()
    await page.locator('.palette-list[aria-busy="false"]').waitFor()
}

describe('the mobile rules (issue 91)', () => {
    test('the site builds and Chrome starts', () => {
        const { exitCode, browser } = phoneSite()
        expect(exitCode).toBe(0)
        expect(browser).toBeDefined()
    })

    // Issue 185: the title of a note in a card or a row of a list is one long
    // word with no break point. Each list takes such a word in each of its
    // titles, with and without motion: the page must not scroll sideways, and
    // the first title must stay whole inside its list (not cut, not hidden).
    test('a list title of one long word does not make a phone page scroll sideways', async () => {
        const word = 'Greenhousewateringcanrotationscheduleforthewholesummerandcompostbins'
        const listed = '[data-listed-note] > span:first-child'
        const hrefOf = async (page: Page, from: string, selector: string): Promise<string> => {
            await page.goto(from)
            return (await page.locator(selector).first().getAttribute('href')) ?? ''
        }
        const lists: {
            name: string
            path: (page: Page) => Promise<string> | string
            titles: string
            open?: (page: Page) => Promise<void>
        }[] = [
            {
                name: 'folder cards',
                path: () => folderPath('50 Field guide'),
                titles: 'main section ul.grid > li > a'
            },
            {
                name: 'folder rows',
                path: () => folderPath(LIST_FOLDER),
                titles: 'main section ul.card > li > a'
            },
            {
                name: 'type hub',
                path: (page) => hrefOf(page, canonicalPath(WIDE), '[data-type-badge]'),
                titles: listed
            },
            { name: 'tag page', path: () => tagPagePath('garden', 1), titles: listed },
            { name: 'other', path: () => otherNotesPath(1), titles: listed },
            { name: 'recent', path: () => recentPath('updated', 1), titles: listed },
            // Issue 173: a canvas in a list, beside its badge.
            {
                name: 'recent canvas',
                path: () => recentPath('added', 1),
                titles: '[data-listed-note]:has([data-canvas-badge]) > span:first-child'
            },
            {
                name: 'folder canvas row',
                path: () => folderPath('50 Field guide'),
                titles: 'main section ul.card > li > a:has([data-canvas-badge]) > span:first-child'
            },
            {
                name: 'backlinks',
                path: (page) =>
                    hrefOf(page, canonicalPath(BUDGET_SAMPLE.hub), 'a[href^="/-/backlinks/"]'),
                titles: '[data-backlink] > a'
            },
            {
                name: 'search',
                path: () => `${SEARCH_PATH}?q=garden`,
                titles: '.search-result .row-link',
                open: async (page) => {
                    await page.waitForSelector('.search-result')
                }
            },
            { name: 'home recent', path: () => '/', titles: '[data-recent] ol > li a[href]' },
            {
                name: 'related notes',
                path: () => canonicalPath(BUDGET_SAMPLE.hub),
                titles: '[data-related-note] > a > span:first-child'
            },
            // Issue 304: the reason on the card can hold the name of a maker.
            {
                name: 'reasons of the related notes',
                path: () => canonicalPath(BUDGET_SAMPLE.hub),
                titles: '[data-related-why]'
            },
            {
                name: 'local graph',
                path: () => canonicalPath(GRAPH_NOTE),
                titles: '[data-graph-neighbors] a',
                open: async (page) => {
                    await openSheet(page, 'graph')
                    await page.locator('[data-local-graph][data-graph-ready]').waitFor()
                }
            },
            {
                name: 'palette',
                path: () => canonicalPath(WIDE),
                titles: '.palette-option-title',
                open: async (page) => {
                    await page.locator('[data-palette]').first().tap()
                    const field = page.getByRole('dialog').getByRole('combobox')
                    await field.waitFor()
                    await field.fill('gar')
                    await askForText(page)
                }
            },
            // Issue 173: a canvas in the results of the search page and of the
            // palette, with its label "Canvas" beside its title.
            {
                name: 'search canvas',
                path: () => `${SEARCH_PATH}?q=garden+board`,
                titles: '.search-result:has(.badge[data-canvas-row]) .row-link',
                open: async (page) => {
                    await page.waitForSelector('.search-result')
                    await markCanvasRows(page, '.search-result')
                }
            },
            {
                name: 'palette canvas',
                path: () => canonicalPath(WIDE),
                titles: '.palette-option:has(.badge[data-canvas-row]) .palette-option-title',
                open: async (page) => {
                    await page.locator('[data-palette]').first().tap()
                    const field = page.getByRole('dialog').getByRole('combobox')
                    await field.waitFor()
                    await field.fill('garden board')
                    await askForText(page)
                    await markCanvasRows(page, '.palette-option')
                }
            }
        ]
        const wide: string[] = []
        for (const width of [320, 360, 390]) {
            for (const reduced of [false, true]) {
                const problemsPerList = await onPhones(
                    lists,
                    namedPhone(width, 'dark', reduced),
                    ({ name }) => name,
                    async (page, list) => {
                        const problems: string[] = []
                        const label = `${list.name} at ${String(width)} px${reduced ? ', less motion' : ''}`
                        await visit(page, await list.path(page))
                        await list.open?.(page)
                        const count = await page.evaluate(
                            ([selector, text]) => {
                                const found = document.querySelectorAll(selector)
                                for (const title of found) title.textContent = text
                                return found.length
                            },
                            [list.titles, word] as const
                        )
                        await still(page)
                        expect(count, label).toBeGreaterThan(0)
                        const cut = await page.evaluate(
                            ([selector, text]) => {
                                const first = document.querySelector<HTMLElement>(selector)
                                const box = first?.closest('ul, ol, [role="listbox"]')
                                if (first == null || box == null) return ['no title in a list']
                                const problems: string[] = []
                                // The page did not draw the list again with its real titles.
                                if (first.textContent !== text)
                                    problems.push('it lost the long word')
                                // The text itself stays inside the list.
                                const range = document.createRange()
                                range.selectNodeContents(first)
                                const words = range.getBoundingClientRect()
                                const edges = box.getBoundingClientRect()
                                if (words.left < edges.left - 1 || words.right > edges.right + 1) {
                                    problems.push(
                                        `its text spans ${String(Math.round(words.width))} px in a list of ${String(Math.round(edges.width))} px`
                                    )
                                }
                                // Nothing from the title up to its list cuts or hides it.
                                for (
                                    let node: HTMLElement | null = first;
                                    node !== null;
                                    node = node === box ? null : node.parentElement
                                ) {
                                    const style = getComputedStyle(node)
                                    const checked =
                                        node === first
                                            ? style.display !== 'inline'
                                            : style.overflowX !== 'visible'
                                    if (checked && node.scrollWidth > node.clientWidth + 1) {
                                        problems.push(
                                            `<${node.tagName.toLowerCase()}> holds ${String(node.scrollWidth)} px in ${String(node.clientWidth)} px`
                                        )
                                    }
                                }
                                return problems
                            },
                            [list.titles, word] as const
                        )
                        problems.push(...cut.map((text) => `${label}: the first title: ${text}`))
                        const findings = (await page.evaluate(MOBILE_RULES, width)).filter(
                            (finding) => finding.rule === 'width'
                        )
                        problems.push(
                            ...describeFindings(findings).map((text) => `${label}: ${text}`)
                        )
                        expect(
                            await page.evaluate(
                                (selector) => document.querySelector(selector)?.textContent,
                                list.titles
                            ),
                            `${label}: the first title still holds the long word`
                        ).toBe(word)
                        return problems
                    }
                )
                wide.push(...problemsPerList.flat())
            }
        }
        expect(wide).toEqual([])
    }, 600_000)
})

// Issue 251 (the layout that the author chose on 2026-12-14): the rows of the
// recent page and of the two recent lists of the home page take the layout of
// the full lists: the title on its first line, then the badge of the note
// type (the "Canvas" badge for a canvas, none for a note with no type) and
// the date on one line under it, at every size; the gap between the rows is
// even whatever the number of lines of a title; the link covers its row, so
// a finger gets 44 px and the focus ring goes around the row.
describe('the rows of the recent lists (issue 251)', () => {
    /** A title of many short words: it wraps in a list of any width, with little room left at the end of a line. */
    const LONG = Array.from({ length: 60 }, () => 'ab').join(' ')

    interface Meta {
        readonly badge: { text: string; family: string | null; canvas: boolean } | null
        readonly date: string | null
    }

    /**
     * The meta line of each row of the recent lists of the page, and of the
     * same note in the full list of the same key, both by `<key> <address>`,
     * read by one reader.
     */
    async function metaLines(
        page: Page
    ): Promise<{ rows: [string, Meta][]; full: Record<string, Meta> }> {
        return page.evaluate(async () => {
            const read = (holder: Element): Meta => {
                const badge = holder.querySelector('.badge')
                return {
                    badge:
                        badge === null
                            ? null
                            : {
                                  text: badge.textContent.trim(),
                                  family: badge.getAttribute('data-type-family'),
                                  canvas: badge.hasAttribute('data-canvas-badge')
                              },
                    date: holder.querySelector('[data-listed-date]')?.textContent.trim() ?? null
                }
            }
            const full: Record<string, Meta> = {}
            for (const key of ['added', 'updated']) {
                const html = await (await fetch(`/-/recent/${key}`)).text()
                const list = new DOMParser().parseFromString(html, 'text/html')
                for (const link of list.querySelectorAll('[data-listed-note]')) {
                    full[`${key} ${link.getAttribute('href') ?? ''}`] = read(link)
                }
            }
            const rows = [...document.querySelectorAll('[data-recent] ol > li')].map(
                (row): [string, Meta] => [
                    `${row.closest('[data-recent]')?.getAttribute('data-recent') ?? ''} ${row.querySelector('a[href]')?.getAttribute('href') ?? ''}`,
                    read(row)
                ]
            )
            return { rows, full }
        })
    }

    interface Layout {
        /** What breaks the layout of a row. */
        readonly problems: string[]
        /** The number of lines of the title of each row. */
        readonly lines: number[]
        /** In each row, from the bottom of the title to the top of its badge and date. */
        readonly inner: number[]
        /** Between two rows, from the bottom of the badge and date to the top of the next title. */
        readonly between: number[]
        /** The height and the width that a pointer can reach the link in, for each row. */
        readonly targets: [number, number][]
    }

    /**
     * Gives the first row of each recent list a title that wraps and the next
     * three a short one, then measures the rows: the text of a title (not its
     * box), its badge and its date, and the points that reach its link.
     */
    async function layoutOf(page: Page): Promise<Layout> {
        return page.evaluate((long) => {
            const problems: string[] = []
            const lines: number[] = []
            const inner: number[] = []
            const between: number[] = []
            const targets: [number, number][] = []
            const linkAt = (x: number, y: number): Element | null =>
                document.elementFromPoint(x, y)?.closest('a') ?? null
            for (const list of document.querySelectorAll('[data-recent] ol')) {
                const name = list.closest('[data-recent]')?.getAttribute('data-recent') ?? ''
                const rows = [...list.querySelectorAll(':scope > li')].slice(0, 4)
                if (rows.length < 4) problems.push(`${name}: ${String(rows.length)} rows`)
                rows.forEach((row, index) => {
                    const link = row.querySelector('a[href]')
                    if (link !== null) link.textContent = index === 0 ? long : 'Short title'
                })
                let last: number | undefined
                rows.forEach((row, index) => {
                    const label = `${name}, row ${String(index + 1)}`
                    const link = row.querySelector<HTMLElement>('a[href]')
                    const metas = [...row.querySelectorAll('.badge, [data-listed-when]')]
                    if (link === null || metas.length === 0) {
                        problems.push(`${label}: no link, or no badge and no date`)
                        return
                    }
                    link.scrollIntoView({ block: 'center', behavior: 'instant' })
                    const range = document.createRange()
                    range.selectNodeContents(link)
                    const text = [...range.getClientRects()].filter((rect) => rect.width > 0)
                    const first = text[0]
                    if (first === undefined) return
                    const top = Math.min(...text.map((rect) => rect.top))
                    const bottom = Math.max(...text.map((rect) => rect.bottom))
                    lines.push(new Set(text.map((rect) => Math.round(rect.top))).size)
                    const boxes = metas.map((meta) => meta.getBoundingClientRect())
                    const metaTop = Math.min(...boxes.map((box) => box.top))
                    const metaBottom = Math.max(...boxes.map((box) => box.bottom))
                    metas.forEach((meta, at) => {
                        const box = boxes[at]
                        if (box === undefined) return
                        if (box.top < bottom - 0.5) {
                            problems.push(
                                `${label}: "${meta.textContent.trim()}" starts at ${String(Math.round(box.top))}, beside the title that ends at ${String(Math.round(bottom))}`
                            )
                        }
                        // The badge and the date share one line.
                        if (Math.abs(box.top - metaTop) > 2) {
                            problems.push(
                                `${label}: "${meta.textContent.trim()}" starts at ${String(Math.round(box.top))}, not on the line of the meta that starts at ${String(Math.round(metaTop))}`
                            )
                        }
                    })
                    // The title has the whole width of its list: no column beside it.
                    const edge = list.getBoundingClientRect().right
                    if (index === 0 && first.right < edge - 40) {
                        problems.push(
                            `${label}: the first line of the title ends at ${String(Math.round(first.right))}, in a list that ends at ${String(Math.round(edge))}`
                        )
                    }
                    inner.push(metaTop - bottom)
                    // In the coordinates of the page: each row scrolls into the view.
                    if (last !== undefined) between.push(top + scrollY - last)
                    last = metaBottom + scrollY
                    // The points of the row that reach its link, down and across the first line.
                    const x = first.left + Math.min(first.width / 2, 10)
                    const y = (first.top + first.bottom) / 2
                    let high = 0
                    for (let at = top - 40; at <= metaBottom + 40; at += 1) {
                        if (linkAt(x, at) === link) high += 1
                    }
                    const box = row.getBoundingClientRect()
                    let wide = 0
                    for (let at = box.left - 40; at <= box.right + 40; at += 1) {
                        if (linkAt(at, y) === link) wide += 1
                    }
                    targets.push([high, wide])
                })
            }
            return { problems, lines, inner, between, targets }
        }, LONG)
    }

    const spread = (values: readonly number[]): number =>
        values.length === 0 ? Infinity : Math.max(...values) - Math.min(...values)

    for (const [name, path] of [
        ['the recent page', '/-/recent'],
        ['the home page', '/']
    ] as const) {
        for (const width of [390, 1280]) {
            test(`${name} at ${String(width)} px: the title, then the badge and the date, with even gaps`, async () => {
                const { browser, server } = siteAndChrome()
                const context =
                    width < 500
                        ? await phone(width, 'dark')
                        : await browser.newContext({
                              viewport: { width, height: 900 },
                              baseURL: server.url
                          })
                try {
                    const page = await context.newPage()
                    await visit(page, path)
                    // The badge and the date of every note, as the full lists show them.
                    const { rows, full } = await metaLines(page)
                    expect(rows.length).toBeGreaterThan(0)
                    for (const [row, meta] of rows) {
                        expect(meta, row).toEqual(full[row] ?? { badge: null, date: null })
                    }
                    const badges = rows.map(([, meta]) => meta.badge)
                    expect(badges.filter((badge) => badge?.family != null).length).toBeGreaterThan(
                        0
                    )
                    // A note with no type: no badge, its date only (the note with other
                    // letters of the budget sample).
                    expect(
                        rows.filter(([, meta]) => meta.badge === null && meta.date !== null).length
                    ).toBeGreaterThan(0)
                    const canvases = badges.filter((badge) => badge?.canvas === true).length
                    if (path === '/') {
                        // The home page leaves the canvases out.
                        expect(canvases).toBe(0)
                    } else {
                        expect(canvases).toBeGreaterThan(0)
                    }
                    const layout = await layoutOf(page)
                    expect(layout.problems).toEqual([])
                    // A wrapped title and short ones.
                    expect(layout.lines.filter((count) => count >= 2).length).toBeGreaterThan(0)
                    expect(layout.lines.filter((count) => count === 1).length).toBeGreaterThan(0)
                    expect(
                        spread(layout.inner),
                        `inside the rows: ${layout.inner.join(', ')}`
                    ).toBeLessThanOrEqual(2)
                    expect(
                        spread(layout.between),
                        `between the rows: ${layout.between.join(', ')}`
                    ).toBeLessThanOrEqual(2)
                    for (const [high, wide] of layout.targets) {
                        expect(high).toBeGreaterThanOrEqual(44)
                        expect(wide).toBeGreaterThanOrEqual(44)
                    }
                } finally {
                    await context.close()
                }
            }, 120_000)
        }

        test(`${name} at 1280 px: the focus ring of the keyboard goes around the whole row`, async () => {
            const { browser, server } = siteAndChrome()
            const context = await browser.newContext({
                viewport: { width: 1280, height: 900 },
                baseURL: server.url
            })
            try {
                const page = await context.newPage()
                await visit(page, path)
                let found = false
                for (let step = 0; step < 80 && !found; step += 1) {
                    await page.keyboard.press('Tab')
                    found = await page.evaluate(
                        () => document.activeElement?.matches('[data-recent] ol > li a') === true
                    )
                }
                expect(found, 'Tab reaches a row of a recent list').toBe(true)
                const ring = await page.evaluate(() => {
                    const link = document.activeElement
                    const row = link?.closest('li')
                    if (link == null || row == null) return undefined
                    const after = getComputedStyle(link, '::after')
                    const box = row.getBoundingClientRect()
                    return {
                        visible: link.matches(':focus-visible'),
                        style: after.outlineStyle,
                        width: parseFloat(after.outlineWidth),
                        // The ring is drawn by the box that covers the row.
                        cover: [
                            Math.round(parseFloat(after.width) - box.width),
                            Math.round(parseFloat(after.height) - box.height)
                        ]
                    }
                })
                expect(ring).toEqual({ visible: true, style: 'solid', width: 2, cover: [0, 0] })
            } finally {
                await context.close()
            }
        }, 120_000)
    }
})
