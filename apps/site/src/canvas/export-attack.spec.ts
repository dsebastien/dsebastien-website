import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Browser, BrowserContext, BrowserContextOptions, Page } from 'playwright-core'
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
import { HOOK_END_LIMIT_MS } from '../browser-site.ts'
import { startSiteBuild } from '../test-build.ts'

// Attacks on the pictures of a canvas (issue 170, D29, point 11 of "The
// build" of the canonical form), by a reviewer, in Chrome on a built site. The
// fixture vault is published with invented canvases made at run time: hostile
// cards (markup in text, raw HTML with handlers, an SVG image with a script,
// an image of another site, a withheld card), a canvas of one card, an empty
// one, one with a card of width 0, one with cards far apart, one of 400 cards
// and one whose places are known, to sample the pixels of the picture. A test
// marked `FAILS on f0527ba6` proves a failure. Invented names only.

const SITE = fileURLToPath(new URL('../..', import.meta.url))
const TIME = '2031-06-01T08:00:00Z'
const FOLDER = '50 Field guide'
const HOSTILE = `${FOLDER}/Hostile board.canvas`
const ONE = `${FOLDER}/One card.canvas`
const EMPTY = `${FOLDER}/Empty board.canvas`
const THIN = `${FOLDER}/Thin card.canvas`
const FAR = `${FOLDER}/Far apart.canvas`
const MANY = `${FOLDER}/Many cards.canvas`
const COLORS = `${FOLDER}/Color board.canvas`
const FIGURE = 'Attachments/hostile-figure.svg'

/** An SVG image with a script, handlers and an outside image (D29: an SVG image becomes a PNG). */
const HOSTILE_FIGURE = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" onload="alert(7)">',
    '<script>alert(8)</script>',
    '<rect width="120" height="80" fill="#3a7d44"/>',
    '<image href="http://example.net/beacon.png" width="10" height="10"/>',
    '</svg>'
].join('')

/** What no picture may hold: the withheld card, its address, the handlers and the outside hosts. */
const NEVER = [
    'Shed inventory',
    'Locked Shed',
    'gardener@',
    'example.org',
    'sprite',
    'beacon',
    'hostile-figure',
    'javascript:',
    '<script',
    '<use',
    '<a ',
    'onload',
    'onerror',
    'foreignObject',
    '<!--',
    '<metadata'
]

type Node = Record<string, string | number>

function text(id: string, x: number, y: number, body: string, size = { w: 400, h: 200 }): Node {
    return { id, type: 'text', text: body, x, y, width: size.w, height: size.h }
}

function hostileCanvas(): string {
    const nodes: Node[] = [
        {
            id: 'g',
            type: 'group',
            label: 'Group </text><script>alert(3)</script>',
            background: FIGURE,
            x: -40,
            y: -60,
            width: 1000,
            height: 1100
        },
        text(
            't1',
            0,
            0,
            `Beans </text><script>alert(1)</script> ]]> & "peas" 'kale' \u0001\u000B end`
        ),
        text(
            't2',
            500,
            0,
            [
                '<img src="x" onerror="alert(2)">',
                '',
                '<svg onload="alert(4)"><circle cx="5" cy="5" r="5"/><use href="http://example.net/sprite.svg#a"/></svg>',
                '',
                '<style>body{display:none}</style>',
                '',
                '<a href="javascript:alert(5)">a hostile link</a>'
            ].join('\n')
        ),
        {
            id: 'l',
            type: 'link',
            url: 'https://example.net/garden',
            x: 0,
            y: 300,
            width: 400,
            height: 200
        },
        {
            id: 'u',
            type: 'link',
            url: 'https://gardener@example.net/x',
            x: 0,
            y: 560,
            width: 400,
            height: 120
        },
        { id: 'i', type: 'file', file: FIGURE, x: 500, y: 300, width: 400, height: 300 },
        {
            id: 'p',
            type: 'file',
            file: 'Attachments/garden-plan.png',
            x: 500,
            y: 700,
            width: 400,
            height: 300
        },
        {
            id: 'w',
            type: 'file',
            file: '90 Locked Shed/Shed inventory.md',
            x: 0,
            y: 720,
            width: 400,
            height: 120
        },
        text('x', 0, 880, ['The pond', '', '![Pond](https://example.org/pond.png)'].join('\n'), {
            w: 400,
            h: 120
        })
    ]
    return JSON.stringify({
        nodes,
        edges: [{ id: 'e', fromNode: 't1', toNode: 'i', label: '</text><script>alert(6)</script>' }]
    })
}

function manyCanvas(): string {
    const nodes: Node[] = []
    for (let index = 0; index < 400; index += 1) {
        const x = (index % 20) * 360
        const y = Math.floor(index / 20) * 220
        nodes.push(
            text(
                `n${String(index)}`,
                x,
                y,
                `## Bed ${String(index + 1)}\n\nSow the **beans** in row ${String(index)}, then water the plot twice a week.`,
                { w: 320, h: 180 }
            )
        )
    }
    return JSON.stringify({ nodes, edges: [] })
}

/** The known places of the canvas whose pixels are sampled. */
const PLACES = {
    group: { x: 0, y: 0, width: 600, height: 400 },
    a: { x: 40, y: 60, width: 240, height: 160 },
    b: { x: 320, y: 60, width: 240, height: 160 }
}

function colorCanvas(): string {
    return JSON.stringify({
        nodes: [
            { id: 'g', type: 'group', label: 'Beds', ...PLACES.group },
            text('a', PLACES.a.x, PLACES.a.y, 'Seed', { w: PLACES.a.width, h: PLACES.a.height }),
            text('b', PLACES.b.x, PLACES.b.y, 'Sprout', { w: PLACES.b.width, h: PLACES.b.height })
        ],
        edges: [{ id: 'e', fromNode: 'a', fromSide: 'right', toNode: 'b', toSide: 'left' }]
    })
}

let stores: TestStores | undefined
let outDir = ''
let exitCode = -1
let server: Server | undefined
let browser: Browser | undefined

beforeAll(async () => {
    stores = await makeTestStores()
    const vault = await copyFixtureVault(stores)
    await writeFile(join(vault, FIGURE), HOSTILE_FIGURE)
    await writeFile(join(vault, HOSTILE), hostileCanvas())
    await writeFile(join(vault, ONE), JSON.stringify({ nodes: [text('o', 0, 0, 'A lone seed')] }))
    await writeFile(join(vault, EMPTY), JSON.stringify({ nodes: [], edges: [] }))
    await writeFile(
        join(vault, THIN),
        JSON.stringify({
            nodes: [
                text('z', 0, 0, 'No width', { w: 0, h: 200 }),
                text('k', 100, 0, 'Some width', { w: 300, h: 200 })
            ]
        })
    )
    await writeFile(
        join(vault, FAR),
        JSON.stringify({
            nodes: [
                text('west', -2_000_000, -1000, 'Far west'),
                text('east', 2_000_000, 1000, 'Far east')
            ]
        })
    )
    await writeFile(join(vault, MANY), manyCanvas())
    await writeFile(join(vault, COLORS), colorCanvas())
    const contentStore = await makeContentStoreCopy(stores)
    const device = nodeDevice({
        noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
        vault,
        contentStore,
        attachmentStorage: stores.attachmentStorage
    })
    const queue = await status(device)
    const mine = [HOSTILE, ONE, EMPTY, THIN, FAR, MANY, COLORS]
    const planned = await plan(device, { include: [...queue.new, ...FIXTURE_CANVASES, ...mine] })
    await publish(device, planned.id, { time: TIME, device: 'garden-shed', face: 'plugin' })
    const cache = join(SITE, '.cache')
    await mkdir(cache, { recursive: true })
    outDir = await mkdtemp(join(cache, 'canvas-export-attack-'))
    const child = startSiteBuild(join(outDir, 'dist'), {
        env: { CONTENT_STORE: contentStore },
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
}, 900_000)

afterAll(async () => {
    await browser?.close()
    await server?.stop()
    if (outDir !== '') await rm(outDir, { recursive: true, force: true })
    await stores?.remove()
}, HOOK_END_LIMIT_MS)

/** Records the SVG of each picture that the page draws, and the blob: addresses. */
const RECORD = `(() => {
    const sources = []
    const blobs = { made: [], revoked: [] }
    window.__pictureSources = sources
    window.__blobs = blobs
    const own = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')
    Object.defineProperty(HTMLImageElement.prototype, 'src', {
        configurable: true,
        get() { return own.get.call(this) },
        set(value) {
            if (String(value).startsWith('data:image/svg+xml')) sources.push(String(value))
            own.set.call(this, value)
        }
    })
    const make = URL.createObjectURL
    const revoke = URL.revokeObjectURL
    URL.createObjectURL = (blob) => { const made = make(blob); blobs.made.push(made); return made }
    URL.revokeObjectURL = (address) => { blobs.revoked.push(address); revoke(address) }
    // The revocation waits a minute: here, a tenth of a second.
    const wait = window.setTimeout
    window.setTimeout = (callback, delay, ...rest) =>
        wait(callback, delay === 60000 ? 100 : delay, ...rest)
})()`

interface Opened {
    readonly context: BrowserContext
    readonly page: Page
    readonly requests: string[]
}

/** A page of the built site, with every request that it makes. */
async function opened(
    vaultPath: string,
    options: BrowserContextOptions = {},
    query = ''
): Promise<Opened> {
    if (browser === undefined || server === undefined) throw new Error('no site')
    const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        acceptDownloads: true,
        baseURL: server.url,
        ...options
    })
    await context.addInitScript(RECORD)
    const pond = await sharp({
        create: { width: 64, height: 48, channels: 3, background: { r: 40, g: 90, b: 160 } }
    })
        .png()
        .toBuffer()
    await context.route(/^https:\/\/example\.(?:org|net)\//u, async (route) => {
        await route.fulfill({ contentType: 'image/png', body: pond })
    })
    const page = await context.newPage()
    const requests: string[] = []
    page.on('request', (request) => {
        requests.push(request.url())
    })
    await page.goto(`${canonicalPath(`${vaultPath}.md`)}${query}`, { waitUntil: 'load' })
    await page.evaluate(async () => {
        await document.fonts.ready
    })
    if ((options.viewport?.width ?? 1280) < 768) {
        await page.locator('label[for="cv-board"]').click()
    }
    return { context, page, requests }
}

const STATUS = '[data-cv-status]'

async function settled(page: Page, timeout = 60_000): Promise<string> {
    await page.waitForFunction(
        () => !/^Making/u.test(document.querySelector('[data-cv-status]')?.textContent ?? ''),
        undefined,
        { timeout }
    )
    return (await page.locator(STATUS).textContent()) ?? ''
}

async function openChoices(page: Page): Promise<void> {
    await page.getByRole('button', { name: 'Picture' }).click()
    await page.getByRole('button', { name: 'Download SVG', disabled: false }).waitFor()
}

/** Presses a choice and gives the downloaded file, its name and the line under the bar. */
async function take(
    page: Page,
    name: string
): Promise<{ bytes: Buffer; file: string; message: string }> {
    const waiting = page.waitForEvent('download', { timeout: 120_000 })
    await page.getByRole('button', { name }).click()
    const download = await waiting
    const bytes = await readFile(await download.path())
    return { bytes, file: download.suggestedFilename(), message: await settled(page) }
}

async function sourcesOf(page: Page): Promise<string[]> {
    const sources = await page.evaluate(
        () => (window as unknown as { __pictureSources: string[] }).__pictureSources
    )
    // The SVG of the PNG; an SVG image of a card, read as base64 data, is not one.
    return sources
        .filter((source) => source.startsWith('data:image/svg+xml;charset=utf-8,'))
        .map((source) => decodeURIComponent(source.slice(source.indexOf(',') + 1)))
}

/** The state of the board that an export must leave as it was. */
async function boardState(page: Page): Promise<string> {
    return page.evaluate(() => {
        const picture = document.querySelector('[data-cv-picture]')
        const sides = [...document.querySelectorAll('[data-cv-near],[data-cv-far]')].map(
            (side) => side.getAttribute('display') ?? '-'
        )
        const active = document.activeElement
        return JSON.stringify({
            viewBox: picture?.getAttribute('viewBox'),
            sides: sides.join(''),
            full: document.querySelector('[data-cv-fullscreen]')?.getAttribute('aria-pressed'),
            focus: active?.getAttribute('aria-label') ?? active?.textContent.trim() ?? ''
        })
    })
}

describe('attacks on the pictures of a canvas (issue 170)', () => {
    test('the site builds', () => {
        expect(exitCode).toBe(0)
    })

    test('hostile cards: the SVG and the source of the PNG are well-formed and hold nothing hostile', async () => {
        const { context, page, requests } = await opened(HOSTILE)
        try {
            const shown = await page.locator('main').innerHTML()
            for (const name of ['Shed inventory', 'gardener@']) expect(shown).not.toContain(name)
            await openChoices(page)
            const before = requests.length
            const svg = await take(page, 'Download SVG')
            const png = await take(page, 'Download PNG')
            const sources = await sourcesOf(page)
            const texts = [svg.bytes.toString('utf8'), ...sources]
            console.warn(`hostile board: ${svg.message} | ${png.message}`)

            expect(svg.message).toStartWith('Downloaded as SVG.')
            expect(png.message).toStartWith('Downloaded as PNG (')
            expect(sources.length).toBeGreaterThan(0)
            for (const source of texts) {
                for (const word of NEVER)
                    expect(source.toLowerCase()).not.toContain(word.toLowerCase())
                expect(source).not.toMatch(/\son\w+=/u)
                expect(source).not.toMatch(/var\(|color-mix\(|\sclass=|\sdata-[\w-]+=/u)
                for (const [, address = ''] of source.matchAll(/(?:href="|url\()([^")]*)/gu)) {
                    expect(address.startsWith('#') || address.startsWith('data:'), address).toBe(
                        true
                    )
                }
                // Well-formed XML: the parser of the browser finds no error.
                const error = await page.evaluate(
                    (one) =>
                        new DOMParser()
                            .parseFromString(one, 'image/svg+xml')
                            .querySelector('parsererror')?.textContent ?? '',
                    source
                )
                expect(error).toBe('')
                expect(source).toContain('Beans')
            }
            // The SVG file has no style of its own: only the source of the PNG has the font.
            expect(svg.bytes.toString('utf8')).not.toContain('<style')
            // The export asked no other site for anything.
            const asked = requests.slice(before).filter((url) => {
                const host = new URL(url).host
                return !url.startsWith('data:') && host !== new URL(server?.url ?? '').host
            })
            expect(asked).toEqual([])
        } finally {
            await context.close()
        }
    }, 180_000)

    // FAILS on f0527ba6: an image of the site that fails (here a raw `<img
    // src="x">` of a card, a missing file) is counted as "an image of another
    // site"; the hostile board has one image of another site, and the line says two.
    test('an image of the site that fails is not called an image of another site', async () => {
        const { context, page } = await opened(HOSTILE)
        try {
            await openChoices(page)
            const svg = await take(page, 'Download SVG')
            expect(svg.message).not.toContain('2 images of other sites')
        } finally {
            await context.close()
        }
    }, 120_000)

    test('each exported SVG, opened alone, loads nothing and runs nothing', async () => {
        const { context, page } = await opened(HOSTILE)
        let files: string[]
        try {
            await openChoices(page)
            const svg = await take(page, 'Download SVG')
            await take(page, 'Download PNG')
            files = [svg.bytes.toString('utf8'), ...(await sourcesOf(page))]
        } finally {
            await context.close()
        }
        if (browser === undefined) throw new Error('no browser')
        const alone = await browser.newContext()
        try {
            for (const [index, file] of files.entries()) {
                const path = join(outDir, `alone-${String(index)}.svg`)
                await writeFile(path, file)
                const keep = process.env['ATTACK_KEEP']
                if (keep !== undefined)
                    await writeFile(join(keep, `alone-${String(index)}.svg`), file)
                const data = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(file)}`
                for (const address of [pathToFileURL(path).href, data, 'about:blank']) {
                    const page = await alone.newPage()
                    const requests: string[] = []
                    const dialogs: string[] = []
                    page.on('request', (request) => {
                        if (!request.url().startsWith('data:')) requests.push(request.url())
                    })
                    page.on('dialog', async (dialog) => {
                        dialogs.push(dialog.message())
                        await dialog.dismiss()
                    })
                    await page.goto(address)
                    if (address === 'about:blank') {
                        // As an image in a page.
                        const decoded = await page.evaluate(async (source) => {
                            const image = new Image()
                            image.src = source
                            document.body.append(image)
                            return image.decode().then(
                                () => `${String(image.naturalWidth)} wide`,
                                (error: unknown) => String(error)
                            )
                        }, data)
                        console.warn(`file ${String(index)} as an image: ${decoded}`)
                        expect(decoded).toEndWith('wide')
                    }
                    // A request or a dialog would come later: no event says that none comes.
                    await page.waitForTimeout(300)
                    expect(requests.filter((url) => url !== address)).toEqual([])
                    expect(dialogs).toEqual([])
                    await page.close()
                }
            }
        } finally {
            await alone.close()
        }
    }, 180_000)

    test('the file name in Chrome, for hostile names of a canvas', async () => {
        const { context, page } = await opened(ONE)
        try {
            await openChoices(page)
            const names: string[] = []
            for (const title of [
                '../../Seed box',
                'CON',
                '...',
                `Seeds${String.fromCodePoint(0x202e)}gnp.exe`
            ]) {
                await page.locator('[data-canvas-title]').evaluate((element, value) => {
                    element.textContent = value
                }, title)
                names.push((await take(page, 'Download SVG')).file)
            }
            console.warn(`names in Chrome: ${JSON.stringify(names)}`)
            expect(names.slice(0, 3)).toEqual(['Seed box.svg', 'canvas.svg', 'canvas.svg'])
            // The rule keeps the override (export-attack-rules.spec.ts), but Chrome
            // replaces it in the name that it gives the file: a guard of Chrome only.
            expect(names[3]).not.toContain(String.fromCodePoint(0x202e))
        } finally {
            await context.close()
        }
    }, 180_000)

    // FAILS on f0527ba6: the export waits for ever: an image of the site that
    // never answers keeps "Making the picture…" on the line, and every choice
    // ignored (the script is busy), until the reader loads the page again.
    test('an image of the site that never answers: the line does not say Making for ever', async () => {
        const { context, page } = await opened(HOSTILE)
        try {
            await openChoices(page)
            await context.route(/garden-plan/u, () => {
                // Never answers.
            })
            await page.getByRole('button', { name: 'Download SVG' }).click()
            const message = await settled(page, 30_000).catch(() => 'Making for 30 seconds')
            expect(message).not.toBe('Making for 30 seconds')
        } finally {
            await context.close()
        }
    }, 120_000)

    test('a drawing that throws in the middle leaves the board as it was, and the next export works', async () => {
        const { context, page } = await opened(HOSTILE)
        try {
            const before = await boardState(page)
            await openChoices(page)
            await page.evaluate(() => {
                const own = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects')
                let calls = 0
                Object.defineProperty(Range.prototype, 'getClientRects', {
                    configurable: true,
                    value(this: Range): DOMRectList {
                        calls += 1
                        if (calls === 5) throw new Error('a drawing that breaks')
                        return (own?.value as (this: Range) => DOMRectList).call(this)
                    }
                })
            })
            await page.getByRole('button', { name: 'Download SVG' }).click()
            const message = await settled(page)
            expect(message).toBe('The picture could not be made. Try the other format.')
            const after = JSON.parse(await boardState(page)) as Record<string, string>
            const first = JSON.parse(before) as Record<string, string>
            expect(after['viewBox']).toBe(first['viewBox'])
            expect(after['sides']).toBe(first['sides'])
            const svg = await take(page, 'Download SVG')
            expect(svg.message).toStartWith('Downloaded as SVG.')
        } finally {
            await context.close()
        }
    }, 120_000)

    // FAILS on f0527ba6: any failure of a PNG is "too large", also when the
    // canvas is small and the drawing broke for another reason; the reader is
    // sent to the SVG for a fault that is not the size.
    test('a PNG whose drawing breaks for another reason than its size does not say too large', async () => {
        const { context, page } = await opened(ONE)
        try {
            await openChoices(page)
            await page.evaluate(() => {
                const own = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects')
                Object.defineProperty(Range.prototype, 'getClientRects', {
                    configurable: true,
                    value(this: Range): DOMRectList {
                        if (this.toString().includes('lone'))
                            throw new Error('a drawing that breaks')
                        return (own?.value as (this: Range) => DOMRectList).call(this)
                    }
                })
            })
            await page.getByRole('button', { name: 'Download PNG' }).click()
            const message = await settled(page)
            console.warn(`a small canvas whose drawing breaks: ${message}`)
            expect(message).not.toContain('too large')
        } finally {
            await context.close()
        }
    }, 120_000)

    test('two presses at once make one file', async () => {
        const { context, page } = await opened(ONE)
        try {
            await openChoices(page)
            let downloads = 0
            page.on('download', () => {
                downloads += 1
            })
            await page.evaluate(() => {
                const svg = [...document.querySelectorAll<HTMLButtonElement>('[data-cv-export]')]
                for (const choice of [svg[3], svg[3], svg[2]]) choice?.click()
            })
            await settled(page)
            // A second file would come later: no event says that none comes.
            await page.waitForTimeout(1500)
            expect(downloads).toBe(1)
        } finally {
            await context.close()
        }
    }, 120_000)

    test('after a zoom near, a pan and in the full screen, the export leaves the view, the side and the focus', async () => {
        const { context, page } = await opened(COLORS)
        try {
            const picture = page.locator('[data-cv-picture]')
            await picture.focus()
            for (let step = 0; step < 4; step += 1) await page.keyboard.press('+')
            await page.keyboard.press('ArrowRight')
            await page.locator('[data-cv-board][data-cv-live]').waitFor({ state: 'attached' })
            await openChoices(page)
            await page.getByRole('button', { name: 'Download SVG' }).focus()
            const before = await boardState(page)
            await page.keyboard.press('Enter')
            await settled(page)
            expect(await boardState(page)).toBe(before)

            await page.getByRole('button', { name: 'Full screen' }).click()
            // The browser says later that the full screen is on: the button says it then.
            await page.locator('[data-cv-fullscreen][aria-pressed="true"]').waitFor()
            await page.getByRole('button', { name: 'Download PNG' }).focus()
            const full = await boardState(page)
            expect(full).toContain('"full":"true"')
            await page.keyboard.press('Enter')
            await settled(page)
            expect(await boardState(page)).toBe(full)
        } finally {
            await context.close()
        }
    }, 120_000)

    // FAILS on f0527ba6: Escape does nothing in the choices; they stay open and
    // the focus stays on the choice (the brief of the review asks for Escape to
    // close them and give the focus back to the button; the canonical form
    // calls them a disclosure and says nothing of Escape).
    test('the choices with the keyboard: Enter opens, Tab moves, Escape closes and the focus comes back', async () => {
        const { context, page } = await opened(ONE)
        try {
            const opener = page.getByRole('button', { name: 'Picture' })
            await opener.focus()
            await page.keyboard.press('Enter')
            await page.getByRole('button', { name: 'Copy as PNG', disabled: false }).waitFor()
            expect(await opener.getAttribute('aria-expanded')).toBe('true')
            await page.keyboard.press('Tab')
            expect(await page.evaluate(() => document.activeElement?.textContent)).toBe(
                'Copy as PNG'
            )
            expect(await page.locator(STATUS).getAttribute('role')).toBe('status')
            await page.keyboard.press('Escape')
            expect(await page.locator('[data-cv-menu]').isHidden()).toBe(true)
            expect(
                await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))
            ).toBe('Picture')
        } finally {
            await context.close()
        }
    }, 120_000)

    // FAILS on f0527ba6: the button of the pictures listens once; when its
    // script does not load (a network that drops for a moment), the button
    // does nothing any more and says nothing, until the page loads again.
    test('a script of the pictures that failed to load once loads at the next press', async () => {
        const { context, page } = await opened(ONE)
        try {
            await context.route(/\/export\.[\w-]+\.js$/u, async (route) => {
                await route.abort()
            })
            await page.getByRole('button', { name: 'Picture' }).click()
            // The line says that the script failed: the button takes a press again.
            await page.waitForFunction(
                () =>
                    document.querySelector('[data-cv-status]')?.textContent ===
                    'The picture could not be made. Try again.',
                undefined,
                { timeout: 10_000 }
            )
            await context.unroute(/\/export\.[\w-]+\.js$/u)
            await page.getByRole('button', { name: 'Picture' }).click()
            await page
                .getByRole('button', { name: 'Download SVG', disabled: false })
                .waitFor({ timeout: 10_000 })
                .catch(() => undefined)
            expect(await page.getByRole('button', { name: 'Download SVG' }).isEnabled()).toBe(true)
        } finally {
            await context.close()
        }
    }, 120_000)

    test('no page names the script of the pictures; a note page never loads it; every blob: is revoked', async () => {
        const dist = join(outDir, 'dist')
        const chunk = (await readdir(join(dist, '_astro'))).find((name) =>
            /^export\.[\w-]+\.js$/u.test(name)
        )
        expect(chunk).toBeDefined()
        const pages: string[] = []
        const walk = async (folder: string): Promise<void> => {
            for (const entry of await readdir(folder, { withFileTypes: true })) {
                const path = join(folder, entry.name)
                if (entry.isDirectory()) await walk(path)
                else if (entry.name.endsWith('.html')) pages.push(path)
            }
        }
        await walk(dist)
        expect(pages.length).toBeGreaterThan(10)
        for (const path of pages) expect(await readFile(path, 'utf8')).not.toContain(chunk ?? '-')

        const note = await opened('10 Garden/Compost basics')
        try {
            await note.page.mouse.move(200, 200)
            // A load of the script would come later: no event says that none comes.
            await note.page.waitForTimeout(500)
            expect(note.requests.filter((url) => /\/export\.[\w-]+\.js$/u.test(url))).toEqual([])
        } finally {
            await note.context.close()
        }

        const { context, page } = await opened(HOSTILE)
        try {
            await openChoices(page)
            await take(page, 'Download SVG')
            await take(page, 'Download PNG')
            // Each address is revoked 0.1 s after its download (RECORD): wait for both.
            await page
                .waitForFunction(
                    () => {
                        const { made, revoked } = (
                            window as unknown as { __blobs: { made: string[]; revoked: string[] } }
                        ).__blobs
                        return revoked.length >= made.length
                    },
                    undefined,
                    { timeout: 10_000 }
                )
                .catch(() => undefined)
            const blobs = await page.evaluate(
                () =>
                    (window as unknown as { __blobs: { made: string[]; revoked: string[] } })
                        .__blobs
            )
            expect(blobs.made.length).toBe(2)
            expect([...blobs.revoked].sort()).toEqual([...blobs.made].sort())
        } finally {
            await context.close()
        }
    }, 180_000)

    test('the clipboard: refused, no supports, and the source of the SVG', async () => {
        const { context, page } = await opened(ONE)
        try {
            await context.grantPermissions(['clipboard-read', 'clipboard-write'])
            await openChoices(page)
            await page.evaluate(() => {
                const write = navigator.clipboard.write.bind(navigator.clipboard)
                ;(window as unknown as { __refuse: boolean }).__refuse = true
                navigator.clipboard.write = async (items) => {
                    if ((window as unknown as { __refuse: boolean }).__refuse) {
                        throw new DOMException('refused', 'NotAllowedError')
                    }
                    await write(items)
                }
            })
            for (const name of ['Copy as PNG', 'Copy as SVG']) {
                await page.getByRole('button', { name }).click()
                const message = await settled(page)
                expect(message).toStartWith('The browser refused the copy. Use Download')
            }
            await page.evaluate(() => {
                ;(window as unknown as { __refuse: boolean }).__refuse = false
                Reflect.deleteProperty(ClipboardItem, 'supports')
            })
            await page.getByRole('button', { name: 'Copy as SVG' }).click()
            expect(await settled(page)).toStartWith('Copied the source of the SVG as text')
            const copied = await page.evaluate(() => navigator.clipboard.readText())
            expect(copied).toStartWith('<svg xmlns="http://www.w3.org/2000/svg"')
            expect(copied).toContain('A lone seed')
        } finally {
            await context.close()
        }
    }, 120_000)

    // FAILS on f0527ba6: on a secure page of a browser that has no
    // ClipboardItem (Firefox before 127), the line blames the address ("it
    // needs a secure address"), which is secure.
    test('a secure page with no ClipboardItem: the message does not blame the address', async () => {
        const { context, page } = await opened(ONE)
        try {
            await openChoices(page)
            expect(await page.evaluate(() => isSecureContext)).toBe(true)
            await page.evaluate(() => {
                Reflect.deleteProperty(window, 'ClipboardItem')
            })
            await page.getByRole('button', { name: 'Copy as PNG' }).click()
            const message = await settled(page)
            expect(message).not.toMatch(/^Copied/u)
            expect(message).not.toContain('secure address')
        } finally {
            await context.close()
        }
    }, 120_000)

    for (const design of ['aurora', 'signal'] as const) {
        for (const mode of ['dark', 'light'] as const) {
            test(`outside the site, ${design} ${mode}: plain colors, and the pixels of the page`, async () => {
                const { context, page } = await opened(
                    COLORS,
                    { colorScheme: mode },
                    `?design=${design}`
                )
                try {
                    await openChoices(page)
                    const svg = (await take(page, 'Download SVG')).bytes.toString('utf8')
                    const png = await take(page, 'Download PNG')
                    for (const source of [svg, ...(await sourcesOf(page))]) {
                        expect(source).not.toMatch(
                            /var\(|color-mix\(|oklch|oklab|color\(|currentColor|\sclass=/u
                        )
                        for (const [, value = ''] of source.matchAll(
                            /\s(?:fill|stroke)="([^"]*)"/gu
                        )) {
                            expect(value, value).toMatch(/^(?:#[0-9a-f]{6}|none|url\(#[\w-]+\))$/u)
                        }
                    }
                    const expected = await page.evaluate(() => {
                        const scratch = document.createElement('canvas').getContext('2d', {
                            willReadFrequently: true
                        })
                        const rgba = (color: string): number[] => {
                            if (scratch === null) return []
                            scratch.clearRect(0, 0, 1, 1)
                            scratch.fillStyle = color
                            scratch.fillRect(0, 0, 1, 1)
                            return [...scratch.getImageData(0, 0, 1, 1).data]
                        }
                        const style = (selector: string): CSSStyleDeclaration | undefined => {
                            const element = document.querySelector(selector)
                            return element === null ? undefined : getComputedStyle(element)
                        }
                        return {
                            theme: document.documentElement.dataset['theme'] ?? '',
                            design: document.documentElement.dataset['design'] ?? '',
                            // The ground that the reader sees: the first fill from the board up.
                            ground: (() => {
                                let element: Element | null =
                                    document.querySelector('[data-cv-picture]')
                                while (element !== null) {
                                    const color = rgba(getComputedStyle(element).backgroundColor)
                                    if ((color[3] ?? 0) > 0) return color
                                    element = element.parentElement
                                }
                                return [255, 255, 255, 255]
                            })(),
                            card: rgba(
                                style('[data-cv-card] foreignObject > div')?.backgroundColor ?? ''
                            ),
                            group: rgba(
                                style('[data-cv-picture] > rect[stroke-dasharray]')?.stroke ?? ''
                            ),
                            edge: rgba(style('[data-canvas-edge]')?.stroke ?? '')
                        }
                    })
                    const [left = 0, top = 0] = (
                        (await page.locator('[data-cv-picture]').getAttribute('data-cv-frame')) ??
                        ''
                    )
                        .split(' ')
                        .map(Number)
                    const { data, info } = await sharp(png.bytes)
                        .raw()
                        .toBuffer({ resolveWithObject: true })
                    const at = (x: number, y: number): number[] => {
                        const index =
                            (Math.round((y - top) * 2) * info.width + Math.round((x - left) * 2)) *
                            info.channels
                        return [...data.subarray(index, index + info.channels)]
                    }
                    const blend = (color: number[]): number[] => {
                        const alpha = (color[3] ?? 255) / 255
                        return [0, 1, 2].map((channel) =>
                            Math.round(
                                (color[channel] ?? 0) * alpha +
                                    (expected.ground[channel] ?? 0) * (1 - alpha)
                            )
                        )
                    }
                    const samples = {
                        ground: [at(left + 4, top + 4), blend(expected.ground)],
                        card: [
                            at(PLACES.a.x + PLACES.a.width / 2, PLACES.a.y + PLACES.a.height - 10),
                            blend(expected.card)
                        ],
                        group: [at(PLACES.group.x + 15, PLACES.group.y), blend(expected.group)],
                        edge: [
                            at(PLACES.a.x + PLACES.a.width + 10, PLACES.a.y + PLACES.a.height / 2),
                            blend(expected.edge)
                        ]
                    }
                    console.warn(
                        `${design} ${mode} (data-theme ${expected.theme}, data-design ${expected.design}): ${JSON.stringify(samples)}`
                    )
                    // FAILS on f0527ba6: the ground of the picture is `fill="none"` (the
                    // body has no fill of its own): a PNG with no ground, whose text of the
                    // dark mode is light on the white of the program where it is pasted.
                    expect(svg).not.toMatch(
                        /^<svg[^>]*>(?:<title>[^<]*<\/title>)?<rect [^>]*fill="none"/u
                    )
                    expect(at(left + 4, top + 4)[3] ?? 255).toBe(255)
                    for (const [name, [got = [], want = []]] of Object.entries(samples)) {
                        for (const channel of [0, 1, 2]) {
                            expect(
                                Math.abs((got[channel] ?? 0) - (want[channel] ?? 0)),
                                `${name} ${JSON.stringify(got)} ${JSON.stringify(want)}`
                            ).toBeLessThanOrEqual(8)
                        }
                    }
                } finally {
                    await context.close()
                }
            }, 180_000)
        }
    }

    // FAILS on f0527ba6: from the far view (the board as the page opens), an
    // image of a card has never loaded (the HTML of the cards is hidden, so the
    // lazy image waits); an image whose size the HTML does not say then has no
    // size, and the picture leaves it out, where the page near shows it.
    //
    // Changed in the correction: the first expectation was a width above 200
    // units ("across its card"), but the image of the fixture board is a file
    // of 16 by 12 px, and the page shows it near at 16 by 12 units (a card of
    // an image is an embed of its file, at its size); with the width and the
    // height in its HTML, the old export drew it at that size too. The test now
    // takes those two attributes away and compares the picture with the page
    // near, for the fixture board and the hostile board (an SVG image).
    test('each image of a card is in the picture at the size that the page shows near', async () => {
        for (const path of [FIXTURE_CANVASES[0] ?? '', HOSTILE]) {
            const { context, page } = await opened(path)
            try {
                await page.evaluate(() => {
                    for (const image of document.querySelectorAll('[data-cv-picture] img')) {
                        image.removeAttribute('width')
                        image.removeAttribute('height')
                    }
                })
                await openChoices(page)
                const svg = (await take(page, 'Download SVG')).bytes.toString('utf8')
                const pictured = [...svg.matchAll(/<image [^>]*width="([\d.]+)"/gu)].map((match) =>
                    Math.round(Number(match[1]))
                )
                // The page near: each image of this site loaded, then measured in units.
                const near = await page.evaluate(async () => {
                    const images = [
                        ...document.querySelectorAll<HTMLImageElement>('[data-cv-picture] img')
                    ].filter((image) => new URL(image.src).origin === location.origin)
                    await Promise.all(
                        images.map((image) => {
                            image.loading = 'eager'
                            return image.decode().catch(() => undefined)
                        })
                    )
                    const sides = [...document.querySelectorAll('[data-cv-near]')]
                    for (const side of sides) side.setAttribute('display', 'inline')
                    const widths = images
                        .filter((image) => image.naturalWidth > 0)
                        .map((image) => {
                            const box = image.closest('foreignObject') as SVGForeignObjectElement
                            const ratio =
                                box.width.baseVal.value / box.getBoundingClientRect().width
                            return Math.round(image.getBoundingClientRect().width * ratio)
                        })
                    for (const side of sides) side.setAttribute('display', 'none')
                    return widths
                })
                console.warn(
                    `${path}: the picture ${JSON.stringify(pictured)}, the page near ${JSON.stringify(near)}`
                )
                expect(near.length).toBeGreaterThan(0)
                for (const width of near) {
                    expect(
                        pictured.some((each) => Math.abs(each - width) <= 1),
                        String(width)
                    ).toBe(true)
                }
            } finally {
                await context.close()
            }
        }
    }, 180_000)

    test('the limits: cards far apart, on a desktop and with a coarse pointer', async () => {
        for (const options of [
            {},
            { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true }
        ] satisfies BrowserContextOptions[]) {
            const { context, page } = await opened(FAR, options)
            try {
                const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches)
                await openChoices(page)
                const started = Date.now()
                const png = await take(page, 'Download PNG')
                const { width, height } = await sharp(png.bytes).metadata()
                console.warn(
                    `far apart, coarse ${String(coarse)}: ${String(width)} × ${String(height)} px in ${String(Date.now() - started)} ms: ${png.message}`
                )
                const side = coarse ? 8192 : 16_384
                expect(width).toBeLessThanOrEqual(side)
                expect(width * height).toBeLessThanOrEqual(coarse ? 16_000_000 : 64_000_000)
                expect(png.message).toContain('the text may be too small to read')
                const svg = await take(page, 'Download SVG')
                expect(svg.message).toStartWith('Downloaded as SVG.')
            } finally {
                await context.close()
            }
        }
    }, 240_000)

    test('a canvas of one card, an empty canvas and a card of width 0', async () => {
        for (const path of [ONE, EMPTY, THIN]) {
            const { context, page } = await opened(path)
            try {
                const button = page.getByRole('button', { name: 'Picture' })
                if ((await button.count()) === 0 || !(await button.isVisible())) {
                    console.warn(`${path}: no button of the pictures`)
                    continue
                }
                await openChoices(page)
                const results: string[] = []
                for (const name of ['Download SVG', 'Download PNG']) {
                    const waiting = page
                        .waitForEvent('download', { timeout: 20_000 })
                        .catch(() => null)
                    await page.getByRole('button', { name }).click()
                    const message = await settled(page)
                    const file = await waiting
                    results.push(`${name}: ${file === null ? 'no file' : 'a file'}, ${message}`)
                }
                console.warn(`${path}: ${results.join(' | ')}`)
                for (const result of results) expect(result).toContain('a file')
            } finally {
                await context.close()
            }
        }
    }, 240_000)

    test('a canvas of 400 cards: the time and the memory of one export', async () => {
        const { context, page } = await opened(MANY)
        try {
            const cdp = await context.newCDPSession(page)
            await cdp.send('Performance.enable')
            const heap = async (): Promise<number> => {
                const { metrics } = await cdp.send('Performance.getMetrics')
                return metrics.find((metric) => metric.name === 'JSHeapUsedSize')?.value ?? 0
            }
            await openChoices(page)
            const report: string[] = []
            for (const name of ['Download SVG', 'Download PNG']) {
                const before = await heap()
                const started = Date.now()
                const file = await take(page, name)
                const after = await heap()
                report.push(
                    `${name}: ${String(Date.now() - started)} ms, ${String(Math.round(file.bytes.length / 1024))} KB, heap ${String(Math.round(before / 1e6))} to ${String(Math.round(after / 1e6))} MB, ${file.message}`
                )
                expect(file.message).toStartWith('Downloaded as')
            }
            console.warn(`400 cards: ${report.join(' | ')}`)
        } finally {
            await context.close()
        }
    }, 300_000)
})
