import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser, Route } from 'playwright-core'
import type { Element } from 'hast'
import { fromHtml } from 'hast-util-from-html'
import { selectAll } from 'hast-util-select'
import {
    FIXTURE_CANVASES,
    FIXTURE_NOTE_TYPES,
    copyFixtureVault,
    launchChrome,
    makeContentStoreCopy,
    makeTestStores,
    type TestStores
} from '@dsebastien-website/testing'
import { canonicalPath } from '@dsebastien-website/resolver'
import { fileNoteTypes, nodeDevice } from '../../../plugin/src/publishing/node/device.ts'
import { plan, publish } from '../../../plugin/src/publishing/tool.ts'
import { startServer, type Server } from '../../server/serve.ts'
import { checkNotePage } from '../budgets.ts'
import { SAMPLE_VIDEO_TITLE, writePreviewSample } from '../link-previews/preview-sample.ts'
import { videoPlayerScript } from '../link-previews/player.ts'
import { playerAddress } from '../link-previews/video.ts'

// The video card of a link card of a video on a built site (issue 169, D24,
// CARD-09, point 15 of "The build" of the canonical form): the fixture
// canvas `Video wall.canvas` has two link cards of a video (one with a start
// time), three link cards that are no video (a channel of the host, another
// site, an address of a video that is not secure) and a link card of a video
// with user information, which the tool withholds. The site is built with the
// previews of the preview sample (`LINK_PREVIEWS=cache`, no request to the
// web), served, and opened in the installed Chrome, which answers every
// request of another host with a refusal. Invented names only.
const SITE = fileURLToPath(new URL('../..', import.meta.url))
const ORIGIN = 'https://notes.example'
const TIME = '2031-06-01T08:00:00Z'
const WALL = '50 Field guide/Video wall.canvas'
const BOARD = FIXTURE_CANVASES[0] ?? ''
const TOUR = 'https://www.youtube.com/watch?v=GardenTour1'

let stores: TestStores | undefined
let outDir = ''
let exitCode = -1
let server: Server | undefined
let browser: Browser | undefined
const pages = new Map<string, string>()

beforeAll(async () => {
    stores = await makeTestStores()
    const vault = await copyFixtureVault(stores)
    const contentStore = await makeContentStoreCopy(stores)
    const device = nodeDevice({
        noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
        vault,
        contentStore,
        attachmentStorage: stores.attachmentStorage
    })
    const planned = await plan(device, { include: [WALL, BOARD, '10 Garden/Compost basics.md'] })
    await publish(device, planned.id, { time: TIME, device: 'garden-shed', face: 'command-line' })
    const parent = join(SITE, '.cache')
    await mkdir(parent, { recursive: true })
    outDir = await mkdtemp(join(parent, 'video-card-spec-'))
    const cache = join(outDir, 'previews')
    await writePreviewSample(cache)
    const child = Bun.spawn(['bun', 'run', 'build', '--outDir', join(outDir, 'dist')], {
        cwd: SITE,
        env: {
            ...process.env,
            CONTENT_STORE: contentStore,
            LINK_PREVIEWS: 'cache',
            LINK_PREVIEWS_CACHE: cache
        },
        stdout: 'ignore',
        stderr: 'inherit'
    })
    exitCode = await child.exited
    if (exitCode !== 0) return
    server = await startServer({ dist: join(outDir, 'dist'), port: 0 })
    for (const canvas of [WALL, BOARD]) {
        pages.set(canvas, await (await fetch(`${server.url}${pathOf(canvas)}`)).text())
    }
    browser = await launchChrome()
}, 300_000)

afterAll(async () => {
    await browser?.close()
    await server?.stop()
    if (outDir !== '') await rm(outDir, { recursive: true, force: true })
    await stores?.remove()
})

function pathOf(canvas: string): string {
    return canonicalPath(`${canvas}.md`)
}

function treeOf(canvas: string): ReturnType<typeof fromHtml> {
    const html = pages.get(canvas)
    if (html === undefined) throw new Error(`no page for ${canvas}`)
    return fromHtml(html)
}

function textOf(element: Element): string {
    return element.children
        .map((child) =>
            child.type === 'text' ? child.value : child.type === 'element' ? textOf(child) : ''
        )
        .join('')
}

/** The video cards of a part of the page. */
function videoCards(part: Element | ReturnType<typeof fromHtml>): Element[] {
    return selectAll('.link-card-video', part)
}

describe('the video card of a link card of a video on a built site (issue 169)', () => {
    test('the site builds', () => {
        expect(exitCode).toBe(0)
    })

    test('a link card of a video is the video card of the site in the list and on the board: the still image of the build, the title; the video for the player in the list only', async () => {
        const tree = treeOf(WALL)
        const [list] = selectAll('[data-cv-list]', tree)
        const [board] = selectAll('[data-cv-board]', tree)
        if (list === undefined || board === undefined) throw new Error('no list or no board')
        for (const part of [list, board]) {
            const cards = videoCards(part)
            // The player is in the list only (on the board, WebKit draws a frame outside its card).
            expect(cards.map((card) => card.properties['dataVideoId'])).toEqual(
                part === list ? ['GardenTour1', 'GardenTour1'] : [undefined, undefined]
            )
            expect(cards.map((card) => card.properties['dataVideoStart'])).toEqual(
                part === list ? [undefined, '90'] : [undefined, undefined]
            )
            const [tour] = cards
            if (tour === undefined) throw new Error('no card')
            expect(selectAll('a', tour).map((link) => link.properties['href'])).toEqual([TOUR])
            const [still] = selectAll('img', tour)
            expect(still?.properties['src']).toMatch(/^\/-\/link-previews\/[0-9a-f]{64}\.webp$/u)
            expect(textOf(tour)).toContain(SAMPLE_VIDEO_TITLE)
            const answer = await fetch(`${server?.url ?? ''}${String(still?.properties['src'])}`)
            expect(answer.status).toBe(200)
            expect(answer.headers.get('content-type')).toBe('image/webp')
        }
        expect(selectAll('iframe', tree)).toEqual([])
    })

    test('every other link card stays a plain link, and the card with user information is a chip with nothing of its address', () => {
        const html = pages.get(WALL) ?? ''
        const [list] = selectAll('[data-cv-list]', treeOf(WALL))
        if (list === undefined) throw new Error('no list')
        const links = selectAll('a[rel="noopener"]', list).map((link) => link.properties['href'])
        expect(links).toEqual([
            'https://www.youtube.com/@garden-club',
            'https://example.org/seeds',
            'http://www.youtube.com/watch?v=GardenTour1'
        ])
        expect(selectAll('[data-canvas-chip]', treeOf(WALL))).toHaveLength(1)
        expect(html).not.toContain('viewer')
    })

    test('the page of a canvas with a video card runs the script of the player of a note page; the page of another canvas does not', async () => {
        // The player is a part of the shared script (issue 232): the page names it.
        const parts = (canvas: string): string[] =>
            selectAll('script[data-parts]', treeOf(canvas)).flatMap((script) =>
                String(script.properties['dataParts']).split(' ')
            )
        expect(parts(WALL)).toContain('video-player')
        expect(parts(BOARD)).not.toContain('video-player')
        const scripts = (canvas: string): string[] =>
            selectAll('script:not([src])', treeOf(canvas)).map(textOf)
        expect(scripts(BOARD).filter((text) => text.includes('data-video-id'))).toEqual([])
        const [shared] = selectAll('script[data-parts]', treeOf(WALL))
        const file = join(outDir, 'dist', ...String(shared?.properties['src']).split('/'))
        expect(await Bun.file(file).text()).toContain(videoPlayerScript)
    })

    test('the page of a canvas with a video card passes the budgets of the note page', async () => {
        const read = async (address: string): Promise<Uint8Array> =>
            new Uint8Array(await readFile(join(outDir, 'dist', decodeURIComponent(address))))
        for (const canvas of [WALL, BOARD]) {
            const check = await checkNotePage(pages.get(canvas) ?? '', read)
            console.error(
                `${canvas}: HTML ${String(check.measure.html)} B, script ${String(check.measure.script)} B (with Brotli)`
            )
            expect(check.failures).toEqual([])
        }
    })

    test('the Markdown form names the card by its host and its address, as before', async () => {
        const answer = await fetch(`${server?.url ?? ''}${pathOf(WALL)}`, {
            headers: { accept: 'text/markdown' }
        })
        const markdown = await answer.text()
        expect(markdown).toContain(`[www.youtube.com](<${TOUR}>)`)
        expect(markdown).not.toContain('viewer')
        expect(markdown).not.toContain(SAMPLE_VIDEO_TITLE)
    })

    for (const [form, width] of [
        ['the list on a phone', 390],
        ['the board on a desktop', 1280]
    ] as const) {
        test(`${form}: no request to another site before the click; the click on the card of the list loads the player of the host without cookies, which the policy allows`, async () => {
            if (browser === undefined) throw new Error('no browser')
            const context = await browser.newContext({
                viewport: { width, height: 900 },
                serviceWorkers: 'block'
            })
            const asked: string[] = []
            const own: string[] = []
            const violations: string[] = []
            await context.exposeFunction('__blocked', (text: string) => {
                violations.push(text)
            })
            await context.addInitScript(() => {
                document.addEventListener('securitypolicyviolation', (event) => {
                    const report = (window as unknown as { __blocked: (text: string) => void })
                        .__blocked
                    report(`${event.effectiveDirective} ${event.blockedURI}`)
                })
            })
            await context.route('**/*', async (route: Route) => {
                const url = route.request().url()
                if (url.startsWith(`${ORIGIN}/`)) {
                    const local = new URL(url)
                    own.push(local.pathname.replace(/[0-9a-f]{64}/u, '<hash>'))
                    const answer = await fetch(
                        `${server?.url ?? ''}${local.pathname}${local.search}`
                    )
                    await route.fulfill({
                        status: answer.status,
                        headers: Object.fromEntries(answer.headers.entries()),
                        body: Buffer.from(await answer.arrayBuffer())
                    })
                    return
                }
                asked.push(url)
                if (url.startsWith('https://www.youtube-nocookie.com/')) {
                    await route.fulfill({ contentType: 'text/html', body: '<p>player</p>' })
                } else {
                    await route.abort()
                }
            })
            const page = await context.newPage()
            await page.goto(`${ORIGIN}${pathOf(WALL)}`, { waitUntil: 'load' })
            await page.evaluate(() => {
                window.scrollTo(0, document.body.scrollHeight)
            })
            await page.waitForTimeout(500)
            expect(asked).toEqual([])
            expect(await page.locator('iframe').count()).toBe(0)
            console.error(`${form}, before the click: ${[...new Set(own)].join(', ')}`)
            const before = own.length
            // The list, also on a desktop: its radio button shows it.
            if (width > 768) await page.locator('label[for="cv-list"]').click()
            await page.locator('[data-cv-list] .link-card-video .link-card-link').first().click()
            const frame = page.locator('[data-cv-list] iframe.link-card-player')
            await frame.waitFor()
            expect(await frame.getAttribute('src')).toBe(playerAddress({ id: 'GardenTour1' }))
            await page.waitForTimeout(500)
            expect(asked).toEqual([playerAddress({ id: 'GardenTour1' })])
            console.error(
                `${form}, after the click: ${asked.join(', ')}; of the site: ${own.slice(before).join(', ') || 'none'}`
            )
            expect(violations).toEqual([])
            await context.close()
        }, 60_000)
    }
})
