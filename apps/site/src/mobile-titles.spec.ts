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
    phoneSite,
    still,
    usePhoneSite,
    visit
} from './mobile-phones.ts'

// The mobile rules on the long titles of the lists of the built fixture site
// (issue 185). The phones and the site: `mobile-phones.ts`.
usePhoneSite()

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
                titles: '.search-result-link',
                open: async (page) => {
                    await page.waitForSelector('.search-result')
                }
            },
            { name: 'home recent', path: () => '/', titles: '[data-recent] ol > li > a' },
            {
                name: 'related notes',
                path: () => canonicalPath(BUDGET_SAMPLE.hub),
                titles: '[data-related-note] > a > span:first-child'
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
                    // The full text answers after the titles and draws every row again.
                    await page.locator('.palette-list[aria-busy="false"]').waitFor()
                    await page.getByRole('dialog').getByRole('option').first().waitFor()
                }
            },
            // Issue 173: a canvas in the results of the search page and of the
            // palette, with its label "Canvas" beside its title.
            {
                name: 'search canvas',
                path: () => `${SEARCH_PATH}?q=garden+board`,
                titles: '.search-result:has(.badge[data-canvas-row]) .search-result-link',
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
                    await page.locator('.palette-list[aria-busy="false"]').waitFor()
                    await page.getByRole('dialog').getByRole('option').first().waitFor()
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
