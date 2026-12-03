import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser, BrowserContext, Page } from 'playwright-core'
import sharp from 'sharp'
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
import { plan, publish, status } from '../../../plugin/src/publishing/tool.ts'
import { startServer, type Server } from '../../server/serve.ts'
import { pngLimits, pngSize } from './export-rules.ts'

// The pictures of a canvas on a built site, in Chrome (issue 170, D29, point
// 11 of "The build" of the canonical form), as a reviewer attacks them: the
// fixture vault is published with its canvases and an invented canvas of
// 12,000 units made at run time, and a stale cleaned canvas is written into
// the store by hand, whose cards and group name a note in a folder of the deny
// list, a heading of it, an image of that folder and an address that is not
// shown. The page shows chips for them; the exported SVG, and the SVG that the
// PNG is drawn from, must hold nothing of them either. Invented names only.
const SITE = fileURLToPath(new URL('../..', import.meta.url))
const TIME = '2031-06-01T08:00:00Z'
const STALE = '50 Field guide/Old shed board.canvas'
const STALE_ID = 'c0ffee00c0ffee70'
const WIDE = '50 Field guide/Wide field.canvas'

/** What the stale canvas names, and no picture may hold. */
const WITHHELD = [
    'Shed inventory',
    'Locked Shed',
    'shed-key',
    'Alarm code',
    'obsidian:',
    'Moonlit vault',
    'Old seed list',
    'seed-list'
]

/** The invented canvas of 12,000 by 4,000 units: cards from one corner to the other. */
function wideCanvas(): string {
    const card = (id: string, x: number, y: number, text: string) => ({
        id,
        type: 'text',
        text,
        x,
        y,
        width: 400,
        height: 200
    })
    const nodes = [card('a', 48, 48, 'Row one of the far field, sown with beans in May.')]
    for (let step = 1; step < 10; step += 1) {
        nodes.push(
            card(`m${String(step)}`, 48 + step * 1150, 48 + step * 370, `Row ${String(step + 1)}`)
        )
    }
    nodes.push(card('z', 11_552, 3752, 'The last row, by the hedge.'))
    return JSON.stringify({
        nodes,
        edges: [{ id: 'e', fromNode: 'a', toNode: 'z', label: 'walk' }]
    })
}

let stores: TestStores | undefined
let outDir = ''
let exitCode = -1
let server: Server | undefined
let browser: Browser | undefined
let manifest = ''

/** The id of a canvas: the name of its entry in the manifest of the store. */
async function idOf(vaultPath: string): Promise<string> {
    for (const name of await readdir(manifest)) {
        const entry = JSON.parse(await readFile(join(manifest, name), 'utf8')) as {
            path: string
            id: string
        }
        if (entry.path === vaultPath) return entry.id
    }
    throw new Error(`no entry of ${vaultPath}`)
}

beforeAll(async () => {
    stores = await makeTestStores()
    const vault = await copyFixtureVault(stores)
    await writeFile(join(vault, WIDE), wideCanvas())
    const contentStore = await makeContentStoreCopy(stores)
    manifest = join(contentStore, 'manifest')
    const device = nodeDevice({
        noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
        vault,
        contentStore,
        attachmentStorage: stores.attachmentStorage
    })
    const queue = await status(device)
    // The canvases by their paths: the queue lists no canvas (issue 164).
    const planned = await plan(device, { include: [...queue.new, ...FIXTURE_CANVASES, WIDE] })
    await publish(device, planned.id, { time: TIME, device: 'garden-shed', face: 'plugin' })
    // A stale stored canvas, which no run of the tool wrote: the build is its second guard.
    const box = { height: 200, width: 400 }
    const stale = {
        edges: [{ fromNode: 't', id: 'e', label: 'kept in', toNode: 'f' }],
        nodes: [
            {
                ...box,
                background: '90 Locked Shed/Attachments/shed-key.png',
                height: 700,
                id: 'g',
                label: 'The old shed',
                type: 'group',
                width: 1000,
                x: -40,
                y: -60
            },
            { ...box, id: 't', text: 'Tools of the season', type: 'text', x: 0, y: 0 },
            {
                ...box,
                file: '90 Locked Shed/Shed inventory.md',
                id: 'f',
                type: 'file',
                x: 500,
                y: 0
            },
            {
                ...box,
                file: '90 Locked Shed/Shed inventory.md',
                id: 'h',
                subpath: '#Alarm code',
                type: 'file',
                x: 0,
                y: 300
            },
            {
                ...box,
                id: 'l',
                type: 'link',
                url: 'obsidian://open?vault=Moonlit vault',
                x: 500,
                y: 300
            },
            { ...box, file: '40 Old/Old seed list.md', id: 'o', type: 'file', x: 0, y: 700 },
            { ...box, file: 'Attachments/seed-list.png', id: 'i', type: 'file', x: 500, y: 700 },
            // An image of another site: the page shows it, the picture cannot read it.
            {
                ...box,
                id: 'x',
                text: ['The pond at dawn', '', '![Pond](https://example.org/pond.png)'].join('\n'),
                type: 'text',
                x: 0,
                y: 1000
            },
            // A formula and a diagram in a card.
            {
                ...box,
                id: 'm',
                text: 'Area of the bed: $w \\times h$',
                type: 'text',
                x: 500,
                y: 1000
            },
            {
                ...box,
                height: 400,
                id: 'd',
                text: ['```mermaid', 'graph TD', '  Seed --> Sprout', '```'].join('\n'),
                type: 'text',
                x: 0,
                y: 1300
            }
        ]
    }
    await writeFile(
        join(manifest, `${STALE_ID}.json`),
        `${JSON.stringify({
            attachments: [],
            cleanedHash: `sha256:${'1'.repeat(64)}`,
            cleaningVersion: 1,
            firstPublished: TIME,
            formerPaths: [],
            id: STALE_ID,
            lastPublished: TIME,
            links: [],
            path: STALE,
            sourceHash: `sha256:${'2'.repeat(64)}`,
            state: 'published'
        })}\n`
    )
    await writeFile(join(contentStore, 'canvases', STALE), JSON.stringify(stale))
    const cache = join(SITE, '.cache')
    await mkdir(cache, { recursive: true })
    outDir = await mkdtemp(join(cache, 'canvas-export-'))
    const child = Bun.spawn(['bun', 'run', 'build', '--outDir', join(outDir, 'dist')], {
        cwd: SITE,
        env: { ...process.env, CONTENT_STORE: contentStore },
        stdout: 'ignore',
        stderr: 'inherit'
    })
    exitCode = await child.exited
    if (exitCode !== 0) return
    server = await startServer({
        dist: join(outDir, 'dist'),
        port: 0,
        attachments: stores.attachmentStorage
    })
    browser = await launchChrome()
}, 600_000)

afterAll(async () => {
    await browser?.close()
    await server?.stop()
    if (outDir !== '') await rm(outDir, { recursive: true, force: true })
    await stores?.remove()
})

/** Records the SVG of each picture that the page draws, so the test reads the source of the pixels. */
const RECORD_SOURCES = `(() => {
    const sources = []
    window.__pictureSources = sources
    const own = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')
    Object.defineProperty(HTMLImageElement.prototype, 'src', {
        configurable: true,
        get() { return own.get.call(this) },
        set(value) {
            if (String(value).startsWith('data:image/svg+xml')) sources.push(String(value))
            own.set.call(this, value)
        }
    })
})()`

/** A desktop page of the built site, with the requests of its scripts. */
async function opened(vaultPath: string): Promise<{
    context: BrowserContext
    page: Page
    scripts: string[]
}> {
    if (browser === undefined || server === undefined) throw new Error('no site')
    const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        acceptDownloads: true,
        baseURL: server.url
    })
    await context.addInitScript(RECORD_SOURCES)
    // An image of another site, which the page shows (the policy allows it as an image).
    const pond = await sharp({
        create: { width: 64, height: 48, channels: 3, background: { r: 40, g: 90, b: 160 } }
    })
        .png()
        .toBuffer()
    await context.route('https://example.org/**', async (route) => {
        await route.fulfill({ contentType: 'image/png', body: pond })
    })
    const page = await context.newPage()
    const scripts: string[] = []
    page.on('request', (request) => {
        const path = new URL(request.url()).pathname
        if (path.endsWith('.js')) scripts.push(path)
    })
    await page.goto(canonicalPath(`${vaultPath}.md`), { waitUntil: 'load' })
    await page.evaluate(async () => {
        await document.fonts.ready
    })
    return { context, page, scripts }
}

/** Presses a choice and gives the downloaded file and the line under the bar. */
async function take(page: Page, name: string): Promise<{ bytes: Buffer; message: string }> {
    const waiting = page.waitForEvent('download')
    await page.getByRole('button', { name }).click()
    const file = await waiting
    const bytes = await readFile(await file.path())
    // `UI_PICTURES=<folder outside the clone>` keeps each file, to look at it.
    const keep = process.env['UI_PICTURES']
    if (keep !== undefined)
        await writeFile(join(keep, `${String(Date.now())}-${file.suggestedFilename()}`), bytes)
    await page.waitForFunction(
        () => !/^Making/u.test(document.querySelector('[data-cv-status]')?.textContent ?? '')
    )
    const message = (await page.locator('[data-cv-status]').textContent()) ?? ''
    return { bytes, message }
}

describe('the pictures of a canvas on the built site (issue 170)', () => {
    test('the site builds', () => {
        expect(exitCode).toBe(0)
    })

    test('the script of the pictures loads at the first press of their button, not with the page', async () => {
        const { context, page, scripts } = await opened(FIXTURE_CANVASES[0] ?? '')
        try {
            // A use of the board loads the zoom and the pan, not the pictures.
            await page.locator('[data-cv-picture]').hover()
            await page.locator('[data-cv-board][data-cv-live]').waitFor({ state: 'attached' })
            expect(scripts.filter((path) => /\/export\.[\w-]+\.js$/u.test(path))).toEqual([])
            await page.getByRole('button', { name: 'Picture' }).click()
            await page.getByRole('button', { name: 'Download SVG' }).waitFor()
            expect(await page.getByRole('button', { name: 'Download SVG' }).isEnabled()).toBe(true)
            expect(scripts.filter((path) => /\/export\.[\w-]+\.js$/u.test(path))).toHaveLength(1)
        } finally {
            await context.close()
        }
    }, 120_000)

    test('a stale stored canvas: the SVG and the source of the PNG hold nothing withheld', async () => {
        const id = await idOf(STALE)
        expect(id).toBe(STALE_ID)
        const html = await readFile(join(outDir, 'dist', '-', 'canvas', `${STALE_ID}.html`), 'utf8')
        for (const name of WITHHELD) expect(html).not.toContain(name)

        const { context, page } = await opened(STALE)
        try {
            await page.getByRole('button', { name: 'Picture' }).click()
            const svg = await take(page, 'Download SVG')
            const png = await take(page, 'Download PNG')
            const sources = await page.evaluate(
                () => (window as unknown as { __pictureSources: string[] }).__pictureSources
            )
            const texts = [
                svg.bytes.toString('utf8'),
                ...sources.map((source) =>
                    decodeURIComponent(source.slice(source.indexOf(',') + 1))
                )
            ]

            const other =
                ' One image of another site is not in the picture: this page cannot read it.'
            expect(svg.message).toBe(`Downloaded as SVG.${other}`)
            expect(png.message).toMatch(/^Downloaded as PNG \(/u)
            expect(png.message).toEndWith(other)
            // The formula is its text, the diagram its shapes with their words.
            const drawn = svg.bytes.toString('utf8')
            expect(drawn).toContain('Area of the bed:')
            expect(drawn).toMatch(/>w<\/text>/u)
            expect(drawn).toContain('Sprout')
            expect(drawn).toMatch(/<svg x="[\d.]+" y="[\d.]+"/u)
            // Its place is a dashed frame, and nothing of its address.
            expect(svg.bytes.toString('utf8')).toContain('stroke-dasharray="6 4"')
            expect(sources.length).toBeGreaterThan(0)
            for (const text of texts) {
                for (const name of WITHHELD) expect(text).not.toContain(name)
                expect(text).not.toContain('foreignObject')
                expect(text).not.toContain('<!--')
                expect(text).not.toContain('<a ')
                expect(text).not.toMatch(/\s(?:class|data-[\w-]+)="/u)
                // The only ids: the clip of a card and the pattern of a group image.
                for (const [, value = ''] of text.matchAll(/\sid="([^"]*)"/gu)) {
                    expect(value).toMatch(/^(?:c\d+|cv-bg-\d+)$/u)
                }
                expect(text).not.toContain('<metadata')
                // Every address is in the file: an id of it, or data.
                for (const [, address = ''] of text.matchAll(/(?:href="|url\()([^")]*)/gu)) {
                    expect(address.startsWith('#') || address.startsWith('data:'), address).toBe(
                        true
                    )
                }
                // The chips of the four withheld file cards and of the address.
                expect(text.split('Not published').length - 1).toBe(5)
                expect(text).toContain('Tools of the season')
                expect(text).not.toContain('example.org')
                expect(text).toContain('The old shed')
            }
            // The PNG has the source of the pixels: it is not blank.
            const stats = await sharp(png.bytes).stats()
            expect(Math.max(...stats.channels.map((channel) => channel.stdev))).toBeGreaterThan(5)
        } finally {
            await context.close()
        }
    }, 120_000)

    test('a canvas of 12,000 units gives a PNG whose text can be read on a desktop', async () => {
        const { context, page } = await opened(WIDE)
        try {
            await page.getByRole('button', { name: 'Picture' }).click()
            const png = await take(page, 'Download PNG')
            const frame = { width: 12_000, height: 4000 }
            const size = pngSize(frame, pngLimits(false))
            const image = sharp(png.bytes)
            const { width, height } = await image.metadata()

            expect([width, height]).toEqual([size.width, size.height])
            expect(size.width * size.height).toBeLessThanOrEqual(64_000_000)
            // The text of a card (14 units) is 16 px high in the picture.
            expect(size.scale * 14).toBeGreaterThan(14)
            expect(png.message).toBe(
                `Downloaded as PNG (${size.width.toLocaleString('en-US')} × ${size.height.toLocaleString('en-US')} px).`
            )
            // The first card: the lines of its text are drawn (dark and light pixels), the ground beside it is plain.
            const region = async (left: number, top: number): Promise<number> => {
                const part = await sharp(png.bytes)
                    .extract({
                        left: Math.round(left * size.scale),
                        top: Math.round(top * size.scale),
                        width: Math.round(360 * size.scale),
                        height: Math.round(120 * size.scale)
                    })
                    .greyscale()
                    .png()
                    .toBuffer()
                // The statistics of sharp read its input: the part is an image of its own.
                const crop = await sharp(part).stats()
                return crop.channels[0]?.stdev ?? 0
            }
            expect(await region(68, 60)).toBeGreaterThan(15)
            expect(await region(6000, 60)).toBeLessThan(1)
        } finally {
            await context.close()
        }
    }, 120_000)
})
