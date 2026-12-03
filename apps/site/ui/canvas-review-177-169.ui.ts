import { expect, test, type Page, type Request } from '@playwright/test'
import { canonicalPath } from '@dsebastien-website/resolver'

// The attack review of issues 177 (an address that names one card) and 169
// (the video card of a link card of a video) in Chromium, WebKit and Firefox,
// at the phone and the desktop size of their project, on the canvases of the
// fixture vault: `Garden board` (cards `plan`, `compost`, `label`, `frost`,
// the withheld card `shed`), `Video wall` (the video cards `tour` and
// `later`) and the note `Embed of a canvas`, which embeds `Bed layout`
// (cards `a1`, `a2`). Invented names only.

const PAGES: Record<string, unknown> = (() => {
    const pages: unknown = JSON.parse(process.env['UI_PAGES'] ?? '{}')
    if (typeof pages !== 'object' || pages === null) throw new Error('UI_PAGES is no object')
    return pages as Record<string, unknown>
})()

function pageOf(name: string): string {
    const path = PAGES[name]
    if (typeof path !== 'string') throw new Error(`UI_PAGES has no page ${name}`)
    return path
}

const CANVAS = pageOf('canvas')
const VIDEOS = pageOf('canvasVideos')
const EMBED_NOTE = canonicalPath('50 Field guide/Embeds/Embed of a canvas.md')
const PICTURE = '[data-cv-picture]'

function isWide(page: Page): boolean {
    return (page.viewportSize()?.width ?? 0) >= 768
}

/** The errors of the page and of its scripts. */
function errorsOf(page: Page): string[] {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (message) => {
        // WebKit warns about a key of the viewport of the site (`interactive-widget`).
        if (message.type() === 'error' && !message.text().startsWith('Viewport argument')) {
            errors.push(message.text())
        }
    })
    return errors
}

async function openAt(page: Page, path: string): Promise<void> {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const answer = await page.goto(path, { waitUntil: 'load' })
    expect([200, 304]).toContain(answer?.status())
}

async function showBoard(page: Page): Promise<void> {
    if (!isWide(page)) await page.locator('label[for="cv-board"]').click()
    await expect(page.locator(PICTURE)).toBeVisible()
}

async function live(page: Page): Promise<void> {
    await page.locator(PICTURE).focus()
    await page.locator('[data-cv-board][data-cv-live]').waitFor({ state: 'attached' })
}

const hashOf = (page: Page): string => new URL(page.url()).hash

test.describe('the address follows many selections (attack 3)', () => {
    // FAILS on 8e94cbbc (WebKit, the three projects): each focus of a card runs
    // `history.replaceState`, and WebKit refuses more than 100 calls in 10 seconds ("Attempt to
    // use history.replaceState() more than 100 times per 10 seconds", an error of the page).
    // A reader who walks the cards with the keys (Tab held down, a canvas of many cards) gets
    // errors, and from the 101st change the address no longer names the selected card: a copy
    // of the address names another card. Chromium and Firefox stayed green in this run.
    test('250 changes of the focus between cards: no error, and the address names the last card', async ({
        page
    }) => {
        const errors = errorsOf(page)
        await openAt(page, CANVAS)
        await showBoard(page)
        await live(page)
        const last = await page.evaluate(() => {
            const cards = [
                ...document.querySelectorAll<SVGGElement>('[data-cv-picture] [data-cv-card]')
            ].filter((card) => (card.getAttribute('data-cv-card') ?? '') !== '')
            let named = ''
            for (let step = 0; step < 250; step += 1) {
                const card = cards[step % cards.length]
                card?.focus()
                named = card?.getAttribute('data-cv-card') ?? ''
            }
            return named
        })
        expect(hashOf(page)).toBe(`#${last}`)
        expect(errors).toEqual([])
    })

    // FAILS on 8e94cbbc (WebKit, 4 of 6 runs on the desktop, also on the phone): the same with
    // the keys, 120 presses of Tab and Shift+Tab; it passes only when the presses take over 10 s.
    test('120 presses of Tab and Shift+Tab between two cards: no error, and the address follows', async ({
        page
    }) => {
        const errors = errorsOf(page)
        await openAt(page, CANVAS)
        await showBoard(page)
        await live(page)
        await page.locator('[data-cv-card="card-plan"]').focus()
        for (let step = 0; step < 120; step += 1) {
            await page.keyboard.press(step % 2 === 0 ? 'Tab' : 'Shift+Tab')
        }
        const focused = await page.evaluate(
            () => document.activeElement?.getAttribute('data-cv-card') ?? null
        )
        expect(focused).not.toBe(null)
        expect(hashOf(page)).toBe(focused === '' || focused === null ? '' : `#${focused}`)
        expect(errors).toEqual([])
    })
})

test.describe('hostile fragments (attack 2)', () => {
    for (const [name, fragment] of [
        ['the prefix alone', '#card-'],
        ['__proto__', '#card-__proto__'],
        ['constructor', '#card-constructor'],
        ['a lone percent sign', '#card-%'],
        ['a NUL', '#card-%00compost'],
        ['a right-to-left mark', '#card-%E2%80%8Fcompost'],
        ['percent-encoded letters of a card', '#card-%63ompost'],
        ['the case of a card', '#card-COMPOST'],
        ['100,000 characters', `#card-${'c'.repeat(100_000)}`]
    ] as const) {
        test(`${name}: no error, the whole board, nothing of the fragment in the page`, async ({
            page
        }) => {
            const errors = errorsOf(page)
            await openAt(page, CANVAS)
            await showBoard(page)
            const whole = await page.locator(PICTURE).getAttribute('viewBox')
            await page.goto('about:blank')
            const start = Date.now()
            await openAt(page, `${CANVAS}${fragment}`)
            const took = Date.now() - start
            await showBoard(page)
            await live(page)
            expect(await page.locator(PICTURE).getAttribute('viewBox')).toBe(whole)
            const html = await page.content()
            expect(html).not.toContain('c'.repeat(50))
            expect(html).not.toContain('COMPOST')
            expect(took).toBeLessThan(15_000)
            expect(errors).toEqual([])
        })
    }
})

test.describe('the place of a named card on a phone (attack 3)', () => {
    for (const script of [true, false]) {
        test.describe(script ? 'with a script' : 'with no script', () => {
            test.use({ javaScriptEnabled: script })
            test('the item of the card is in view, under the sticky header', async ({ page }) => {
                await openAt(page, `${CANVAS}#card-frost`)
                test.skip(isWide(page), 'a phone opens on the list')
                const item = page.locator('#card-frost').locator('xpath=..')
                await expect(item).toBeInViewport()
                const header = await page.locator('.site-header').boundingBox()
                const box = await item.boundingBox()
                if (header === null || box === null) throw new Error('not drawn')
                expect(box.y).toBeGreaterThanOrEqual(header.y + header.height - 1)
            })
        })
    }
})

test.describe('the list and the radio buttons on a wide screen (attack 4)', () => {
    test('with a script, the list stays hidden after a flight, Escape and an address of a card', async ({
        page
    }) => {
        await openAt(page, `${CANVAS}#card-compost`)
        test.skip(!isWide(page), 'a phone shows the list')
        await live(page)
        await expect(page.locator('[data-cv-list]')).toBeHidden()
        // The whole board, then a flight to another card.
        await page.keyboard.press('0')
        await page.locator('[data-cv-card="card-label"]').click()
        await expect(page.locator('[data-cv-list]')).toBeHidden()
        await page.keyboard.press('Escape')
        await expect(page.locator('[data-cv-list]')).toBeHidden()
        await expect(page.locator(PICTURE)).toBeVisible()
    })

    test.describe('with no script', () => {
        test.use({ javaScriptEnabled: false })
        for (const fragment of ['#cv-list', '#cv-board', '#card-cv-list', '#card-frost']) {
            test(`${fragment}: Board and List still choose the form`, async ({ page }) => {
                await openAt(page, `${CANVAS}${fragment}`)
                test.skip(!isWide(page), 'the phone is the test of 177')
                await page.locator('label[for="cv-list"]').click()
                await expect(page.locator('[data-cv-list]')).toBeVisible()
                await expect(page.locator(PICTURE)).toBeHidden()
                await page.locator('label[for="cv-board"]').click()
                await expect(page.locator('[data-cv-list]')).toBeHidden()
                await expect(page.locator(PICTURE)).toBeVisible()
            })
        }
    })

    test('the cost of the rule `.cv-list:has(:target)` on a list of 400 items', async ({
        page
    }, info) => {
        test.skip(info.project.name !== 'chromium-desktop', 'one measure is enough')
        await openAt(page, CANVAS)
        // The rule of the page applies with no script only: the same rule, with no media query.
        const measure = (rule: boolean): Promise<number> =>
            page.evaluate(async (withRule) => {
                document.querySelector('#review-rule')?.remove()
                if (withRule) {
                    const style = document.createElement('style')
                    style.id = 'review-rule'
                    style.textContent = '.cv-list:has(:target){display:block}'
                    document.head.append(style)
                }
                const list = document.querySelector('[data-cv-list]')
                if (list === null) throw new Error('no list')
                const items = list.querySelectorAll(':scope > li')
                for (let index = list.children.length; index < 400; index += 1) {
                    const copy = items[index % items.length]?.cloneNode(true) as HTMLElement
                    copy.id = `review-${String(index)}`
                    copy.querySelectorAll('[id]').forEach((element) => {
                        element.id = `review-${String(index)}-${element.id}`
                    })
                    list.append(copy)
                }
                const targets = [...list.querySelectorAll('[id]')].slice(0, 60)
                await new Promise((resolve) => requestAnimationFrame(resolve))
                const start = performance.now()
                for (const target of targets) {
                    location.hash = `#${target.id}`
                    if (getComputedStyle(list).display === '' || document.body.offsetHeight < 0) {
                        throw new Error('no style')
                    }
                }
                return (performance.now() - start) / targets.length
            }, rule)
        const without = await measure(false)
        await openAt(page, CANVAS)
        const withRule = await measure(true)
        console.warn(
            `a change of the target on 400 items: ${without.toFixed(2)} ms with no rule, ${withRule.toFixed(2)} ms with the rule`
        )
        expect(withRule).toBeLessThan(without + 16)
    })
})

/** The requests of a page, by their addresses. */
function requestsOf(page: Page): string[] {
    const seen: string[] = []
    page.on('request', (request: Request) => seen.push(request.url()))
    return seen
}

test.describe('what the page of a canvas with a video card loads (attack 5)', () => {
    for (const script of [true, false]) {
        test.describe(script ? 'with a script' : 'with no script', () => {
            test.use({ javaScriptEnabled: script })
            test('before any click: only this site, and the same policy as another canvas', async ({
                page,
                baseURL
            }, info) => {
                const seen = requestsOf(page)
                await openAt(page, VIDEOS)
                await page.waitForLoadState('networkidle')
                if (isWide(page) && script) {
                    // Near on the board: the still images of the cards show.
                    await live(page)
                    await page.locator('[data-cv-card="card-tour"]').click()
                    await page.waitForLoadState('networkidle')
                }
                const origin = new URL(baseURL ?? '').origin
                const elsewhere = seen.filter((url) => new URL(url).origin !== origin)
                console.warn(
                    `${info.project.name} ${script ? 'script' : 'no script'}: ${String(seen.length)} requests: ${seen
                        .map((url) =>
                            new URL(url).origin === origin ? new URL(url).pathname : url
                        )
                        .join(' ')}`
                )
                expect(elsewhere).toEqual([])
                expect(await page.locator('iframe').count()).toBe(0)
                expect(
                    await page.locator('link[rel~="preconnect"], link[rel~="dns-prefetch"]').count()
                ).toBe(0)
                const policy = async (path: string): Promise<string | undefined> =>
                    (await page.request.get(path)).headers()['content-security-policy']
                expect(await policy(VIDEOS)).toBe(await policy(CANVAS))
            })
        })
    }

    test('the embed of a canvas in a note at an address of a card: no jump, no error, nothing of another site', async ({
        page,
        baseURL
    }) => {
        const errors = errorsOf(page)
        const seen = requestsOf(page)
        await openAt(page, `${EMBED_NOTE}#card-a2`)
        await page.waitForLoadState('networkidle')
        expect(await page.evaluate(() => scrollY)).toBe(0)
        expect(await page.locator('[id="card-a2"]').count()).toBe(0)
        const origin = new URL(baseURL ?? '').origin
        expect(seen.filter((url) => new URL(url).origin !== origin)).toEqual([])
        expect(errors).toEqual([])
    })
})
