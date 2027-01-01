import { describe, expect, test } from 'bun:test'
import { TYPES_PATH, canonicalPath } from '@dsebastien-website/resolver'
import { MOBILE_RULES } from './mobile-rules.ts'
import {
    GRAPH_NOTE,
    MODES,
    WIDE,
    WIDTHS,
    check,
    chrome,
    describeFindings,
    everyPageType,
    namedPhone,
    onPhones,
    openFolds,
    pageFindings,
    phone,
    phoneSite,
    screenshot,
    usePhoneSite,
    visit,
    type NamedPhone
} from './mobile-phones.ts'

// The mobile rules on every page type of the built fixture site, at 320, 390
// and 768 px in both modes (issue 91, R95), the list view of the list pages,
// and the guards of the rules themselves. The phones and the site:
// `mobile-phones.ts`.
usePhoneSite()

describe('the mobile rules (issue 91)', () => {
    test('the site builds and Chrome starts', () => {
        const { exitCode, browser } = phoneSite()
        expect(exitCode).toBe(0)
        expect(browser).toBeDefined()
    })

    for (const mode of MODES) {
        for (const width of WIDTHS) {
            test(`every page type passes at ${String(width)} px in the ${mode} mode`, async () => {
                const findingsPerPage = await onPhones(
                    await everyPageType(),
                    namedPhone(width, mode),
                    ({ path }) => path,
                    async (page, { name, path, status, use }) => {
                        const answer = await visit(page, path)
                        if (status !== undefined) expect(answer, name).toBe(status)
                        await use?.(page)
                        expect(
                            await page.evaluate(() => document.documentElement.dataset['theme'])
                        ).toBe(mode)
                        await openFolds(page)
                        const findings = pageFindings(name, path, await check(page))
                        await screenshot(page, `${String(width)}-${mode}-${name}`)
                        return findings
                    }
                )
                expect(findingsPerPage.flat()).toEqual([])
            }, 300_000)
        }
    }

    // Issue 153 (R127): the tests above run as a visitor gets the site, with
    // the motion and its late style sheet. A reader who asks for less motion
    // gets no late style sheet: one pass for that reader.
    test('every page type passes at 390 px for a reader who asks for less motion', async () => {
        const findingsPerPage = await onPhones(
            await everyPageType(),
            namedPhone(390, 'dark', true),
            ({ path }) => path,
            async (page, { name, path, status, use }) => {
                const answer = await visit(page, path)
                if (status !== undefined) expect(answer, name).toBe(status)
                await use?.(page)
                expect(await page.locator('link[data-motion]').count(), name).toBe(0)
                await openFolds(page)
                return pageFindings(name, path, await check(page))
            }
        )
        expect(findingsPerPage.flat()).toEqual([])
    }, 300_000)

    // Issue 227: the list view of the list pages and of the type index (issue
    // 236) on a phone, in both modes: the rules pass (the two buttons of the
    // switch are 44 px high on a touch screen), and the meta line of a row is
    // under its title.
    for (const mode of MODES) {
        test(`the list view of the list pages passes at 320 and 390 px in the ${mode} mode`, async () => {
            const failures: string[] = []
            // A page of the tag index (issue 236) lists tags, not notes; the
            // type index has the switch too.
            const lists = (await everyPageType()).filter(({ path }) =>
                /^\/-\/(types$|(types|tags|other|recent)\/(?!letter\/))/u.test(path)
            )
            for (const width of [320, 390]) {
                // Checked at each width, as when each width found its own lists.
                expect(lists.map(({ path }) => path)).toContain(TYPES_PATH)
                expect(lists.length).toBeGreaterThanOrEqual(6)
                const listPhone: NamedPhone = {
                    name: `${String(width)} px, ${mode}, list view`,
                    open: async () => {
                        const context = await phone(width, mode)
                        try {
                            await context.addInitScript(() => {
                                localStorage.setItem('list-view', 'list')
                            })
                        } catch (error) {
                            await context.close()
                            throw error
                        }
                        return context
                    }
                }
                const findingsPerList = await onPhones(
                    lists,
                    listPhone,
                    ({ path }) => path,
                    async (page, { name, path }) => {
                        await visit(page, path)
                        const where = `${name} (${path}) at ${String(width)} px`
                        const shown = await page.evaluate(() => {
                            const rows = [...document.querySelectorAll('[data-listed-note]')]
                            return {
                                view: document.documentElement.dataset['listView'],
                                display: getComputedStyle(
                                    document.querySelector('[data-list]') ?? document.body
                                ).display,
                                buttons: [
                                    ...document.querySelectorAll('[data-list-view-choice]')
                                ].map((button) => button.getBoundingClientRect().height),
                                under: rows.every((row) => {
                                    const title = row.firstElementChild
                                    const meta = row.lastElementChild
                                    if (title === null || meta === null || title === meta) {
                                        return true
                                    }
                                    return (
                                        meta.getBoundingClientRect().top >=
                                        title.getBoundingClientRect().bottom - 1
                                    )
                                })
                            }
                        })
                        expect(shown.view, where).toBe('list')
                        expect(shown.display, where).toBe('block')
                        expect(shown.buttons, where).toHaveLength(2)
                        for (const height of shown.buttons) {
                            expect(height, where).toBeGreaterThanOrEqual(44)
                        }
                        expect(shown.under, where).toBe(true)
                        const findings = (await check(page)).map(
                            (finding) => `${where}: ${finding}`
                        )
                        await screenshot(page, `${String(width)}-${mode}-list-view-${name}`)
                        return findings
                    }
                )
                failures.push(...findingsPerList.flat())
            }
            expect(failures).toEqual([])
        }, 300_000)
    }

    // The guard of the hover (R95, issue 153): a media block about the pointer
    // that the screen does not match does not count, any other block does. A
    // laptop with a touch screen matches `(hover: hover)` and has a coarse
    // pointer too: Chrome cannot show one, so its media queries are given.
    test('a hover rule for a mouse fails on a laptop with a touch screen, unless it leaves out a coarse pointer', async () => {
        const browser = chrome()
        const screens: Record<string, Record<string, boolean>> = {
            'touch phone': { hover: false, pointer: false, coarse: true },
            'touch laptop': { hover: true, pointer: true, coarse: true },
            'mouse desktop': { hover: true, pointer: true, coarse: false }
        }
        const cases = {
            'hover alone': '(hover: hover)',
            'with no coarse pointer': '(hover: hover) and (not (any-pointer: coarse))'
        }
        const found: Record<string, string> = {}
        const context = await browser.newContext({ viewport: { width: 1024, height: 700 } })
        try {
            const page = await context.newPage()
            for (const [screen, media] of Object.entries(screens)) {
                for (const [name, query] of Object.entries(cases)) {
                    await page.setContent(
                        `<style>@media ${query} { .card:hover { translate: 0 -2px; } }</style><a class="card" href="#x">Card</a>`
                    )
                    // The media queries of the screen, in place of the ones of Chrome.
                    await page.evaluate((features) => {
                        const term = (text: string): boolean => {
                            const not = /^\(not (.+)\)$/u.exec(text)
                            if (not !== null) return !term(not[1] ?? '')
                            if (text === '(hover: hover)') return features['hover'] === true
                            if (text === '(pointer: fine)') return features['pointer'] === true
                            if (text === '(any-pointer: coarse)') return features['coarse'] === true
                            return false
                        }
                        Object.assign(window, {
                            matchMedia: (query: string) => ({
                                matches: query.split(' and ').every((part) => term(part.trim()))
                            })
                        })
                    }, media)
                    const hovers = (await page.evaluate(MOBILE_RULES, 1024)).filter(
                        (finding) => finding.rule === 'hover'
                    )
                    found[`${screen}, ${name}`] = hovers.length === 0 ? 'passes' : 'fails'
                }
            }
        } finally {
            await context.close()
        }
        expect(found).toEqual({
            'touch phone, hover alone': 'passes',
            'touch phone, with no coarse pointer': 'passes',
            'touch laptop, hover alone': 'fails',
            'touch laptop, with no coarse pointer': 'passes',
            // A mouse sees the lift: the guard counts what applies on the screen.
            'mouse desktop, hover alone': 'fails',
            'mouse desktop, with no coarse pointer': 'fails'
        })
    })

    // Issue 236: a link of the breadcrumb is as wide as its text and grows its
    // target to 44 px with a pseudo-element of its own. The rule measures both.
    test('a control that grows its target with its own pseudo-element has the size of both', async () => {
        const browser = chrome()
        const found: Record<string, string[]> = {}
        const context = await browser.newContext({ viewport: { width: 390, height: 700 } })
        try {
            const page = await context.newPage()
            for (const size of [44, 40]) {
                await page.setContent(
                    `<style>a { position: relative; display: flex; width: 20px; height: 44px; }
                    a::after { content: ''; position: absolute; inset-block: 0; left: 50%;
                    translate: -50% 0; width: max(100%, ${String(size)}px); }</style>
                    <p><a href="#x">Go</a></p>`
                )
                found[`${String(size)} px`] = describeFindings(
                    (await page.evaluate(MOBILE_RULES, 390)).filter(
                        (finding) => finding.rule === 'target'
                    )
                )
            }
        } finally {
            await context.close()
        }
        expect(found).toEqual({
            '44 px': [],
            '40 px': ['target: <a> "Go" is 40 by 44 px']
        })
    })

    // Issue 153 (R127): with the motion, the title of a note page is as wide
    // as its text; a title of one long word must still break in the column.
    // The title of a built note page takes such a word in the page.
    test('a title of one long word stays in the column at 320 px', async () => {
        for (const reduced of [false, true]) {
            const context = await phone(320, 'dark', reduced)
            try {
                const page = await context.newPage()
                await visit(page, canonicalPath(WIDE))
                await page.evaluate(() => {
                    const title = document.querySelector('h1[data-note-title]')
                    if (title === null) throw new Error('no title')
                    title.textContent =
                        'Greenhousewateringcanrotationscheduleforthewholesummer_andthecompostbins'
                })
                const findings = (await page.evaluate(MOBILE_RULES, 320)).filter(
                    (finding) => finding.rule === 'width'
                )
                expect(describeFindings(findings), reduced ? 'less motion' : 'motion').toEqual([])
                expect(
                    await page.evaluate(
                        () =>
                            document.querySelector('h1[data-note-title]')?.getBoundingClientRect()
                                .width ?? 0
                    )
                ).toBeLessThanOrEqual(320)
            } finally {
                await context.close()
            }
        }
    }, 60_000)

    // The sentence around a link can hold a web address, which has no place to
    // break: the page was then wider than the phone, and a bar fixed at its
    // right edge was off the screen (issue 301).
    test('a long web address in the sentence of a backlink stays in the column at 320 px', async () => {
        const context = await phone(320, 'dark')
        try {
            const page = await context.newPage()
            await visit(page, canonicalPath(GRAPH_NOTE))
            await page.evaluate(() => {
                const sentence = document.querySelector('[data-backlink-context]')
                if (sentence === null) throw new Error('no sentence of a backlink')
                sentence.append(
                    ' https://garden.example/r/compost/comments/1a2b3c/how_do_you_keep_a_barrel_clean_all_winter/'
                )
            })
            const findings = (await page.evaluate(MOBILE_RULES, 320)).filter(
                (finding) => finding.rule === 'width'
            )
            expect(describeFindings(findings)).toEqual([])
        } finally {
            await context.close()
        }
    }, 60_000)
})
