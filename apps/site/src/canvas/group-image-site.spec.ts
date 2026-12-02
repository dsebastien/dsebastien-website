import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser } from 'playwright-core'
import { fromHtml } from 'hast-util-from-html'
import { selectAll } from 'hast-util-select'
import {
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
import { writeReleaseVariants } from '../../worker/image-variants.ts'
import { startServer, type Server } from '../../server/serve.ts'

// The image behind a group and the images of the cards on a built site
// (issue 179, D10, D8): the fixture canvas `Shade map.canvas` has an image
// behind a group in the three styles, a group whose image is in a folder of
// the deny list, and a card of a wide image. A second canvas is written into
// the store by hand, stale: its groups name images that its entry does not
// have. The site is built, served with the variants of its images, and
// opened in Chrome as a phone. Invented names only.
const SITE = fileURLToPath(new URL('../..', import.meta.url))
const TIME = '2031-06-01T08:00:00Z'
const BOARD = '50 Field guide/Shade map.canvas'
const STALE = '50 Field guide/Old shade.canvas'
const STALE_ID = 'c0ffee00c0ffee79'
const PLAN_NOTE = '10 Garden/Garden plan.md'

/** The key and the width of a variant, from its address. */
function variantOf(path: string): { key: string; step: number } | undefined {
    const match = /^\/-\/attachments\/([0-9a-f]{64})\/w(\d+)-\d+\/[^/]+\.webp$/u.exec(path)
    return match === null ? undefined : { key: match[1] ?? '', step: Number(match[2]) }
}

let stores: TestStores | undefined
let outDir = ''
let variants = ''
let exitCode = -1
let server: Server | undefined
let browser: Browser | undefined

async function pageOf(vaultPath: string): Promise<string> {
    const html = await readFile(
        join(outDir, 'dist', '-', 'canvas', `${await idOf(vaultPath)}.html`)
    )
    return html.toString('utf8')
}

/** The id of a canvas: the name of its entry in the manifest of the store. */
let manifest = ''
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
    const contentStore = await makeContentStoreCopy(stores)
    manifest = join(contentStore, 'manifest')
    const device = nodeDevice({
        noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
        vault,
        contentStore,
        attachmentStorage: stores.attachmentStorage
    })
    // The note that has the small image as its attachment, so the stale canvas
    // can name an image that the build has, of another entry.
    const planned = await plan(device, { include: [BOARD, PLAN_NOTE] })
    await publish(device, planned.id, { time: TIME, device: 'garden-shed', face: 'plugin' })
    const box = { height: 300, width: 600, x: 0 }
    const stale = {
        edges: [],
        nodes: [
            {
                ...box,
                background: '90 Locked Shed/Attachments/shed-key.png',
                backgroundStyle: 'cover',
                id: 'a',
                label: 'Locked',
                type: 'group',
                y: 0
            },
            {
                ...box,
                background: 'Attachments/garden-plan.png',
                id: 'b',
                label: 'Of another note',
                type: 'group',
                y: 400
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
    outDir = await mkdtemp(join(cache, 'group-image-'))
    const child = Bun.spawn(['bun', 'run', 'build', '--outDir', join(outDir, 'dist')], {
        cwd: SITE,
        env: { ...process.env, CONTENT_STORE: contentStore },
        stdout: 'ignore',
        stderr: 'inherit'
    })
    exitCode = await child.exited
    if (exitCode !== 0) return
    // The variants, as a deploy makes them (issue 87).
    variants = join(outDir, 'variants')
    await writeReleaseVariants(contentStore, stores.attachmentStorage, variants)
    server = await startServer({
        dist: join(outDir, 'dist'),
        port: 0,
        attachments: stores.attachmentStorage,
        variants
    })
    browser = await launchChrome()
}, 600_000)

afterAll(async () => {
    await browser?.close()
    await server?.stop()
    if (outDir !== '') await rm(outDir, { recursive: true, force: true })
    await stores?.remove()
})

describe('the image behind a group on the built site (issue 179)', () => {
    test('the site builds', () => {
        expect(exitCode).toBe(0)
    })

    test('the board draws the image in the three styles, and not the image of the deny list', async () => {
        const html = await pageOf(BOARD)
        const page = fromHtml(html)
        const images = selectAll('[data-cv-picture] pattern > image', page)
        const meadow = /^\/-\/attachments\/[0-9a-f]{64}\/wide-meadow\.png$/u

        expect(images.map((image) => image.properties['preserveAspectRatio'])).toEqual([
            'xMidYMid slice',
            'xMidYMid meet',
            undefined
        ])
        const [cover, ratio, repeat] = images.map((image) => String(image.properties['href']))
        // Cover: the image is drawn wider than its largest variant, so it is the file.
        expect(cover).toMatch(meadow)
        // Ratio: 900 units wide, so the variant of 1,200 pixels.
        expect(variantOf(ratio ?? '')?.step).toBe(1200)
        // Repeat: a small image has no variant.
        expect(repeat).toMatch(/^\/-\/attachments\/[0-9a-f]{64}\/garden-plan\.png$/u)
        expect(selectAll('[data-cv-picture] rect[fill^="url(#cv-bg-"]', page)).toHaveLength(3)
        // The group of the deny list keeps its frame and its label, with no image.
        expect(html).toContain('The shed')
        expect(selectAll('[data-cv-list] image, [data-cv-list] pattern', page)).toHaveLength(0)
    })

    test('a stale stored canvas draws no image that its entry does not have', async () => {
        const html = await pageOf(STALE)

        expect(selectAll('pattern, image', fromHtml(html))).toHaveLength(0)
        expect(html).toContain('Of another note')
    })

    test('no output of the build names the image of the deny list', async () => {
        const dist = join(outDir, 'dist')
        for (const entry of await readdir(dist, { recursive: true, withFileTypes: true })) {
            if (!entry.isFile()) continue
            const text = await readFile(join(entry.parentPath, entry.name), 'latin1')
            expect(text, entry.name).not.toContain('shed-key')
            expect(text, entry.name).not.toContain('Locked Shed/Attachments')
        }
    })

    test('the card of an image offers its variants, and a phone loads a variant', async () => {
        if (browser === undefined || server === undefined) throw new Error('no site')
        const page = fromHtml(await pageOf(BOARD))
        const [card] = selectAll('[data-cv-list] img', page)
        expect(String(card?.properties['srcSet'])).toMatch(/w480-1\/wide-meadow\.png\.webp 480w/u)

        const context = await browser.newContext({
            viewport: { width: 390, height: 740 },
            deviceScaleFactor: 2,
            isMobile: true,
            hasTouch: true,
            baseURL: server.url
        })
        try {
            const tab = await context.newPage()
            const loaded = new Map<string, number>()
            tab.on('response', (response) => {
                const path = new URL(response.url()).pathname
                if (path.startsWith('/-/attachments/')) {
                    void response.body().then(
                        (body) => loaded.set(path, body.length),
                        () => loaded.set(path, -1)
                    )
                }
            })
            await tab.goto(canonicalPath(`${BOARD}.md`), { waitUntil: 'load' })
            const current = await tab.evaluate(() => {
                const image = document.querySelector<HTMLImageElement>('[data-cv-list] img')
                return image === null ? '' : new URL(image.currentSrc).pathname
            })
            await tab.waitForTimeout(300)
            const variant = variantOf(current)
            expect(variant).toBeDefined()
            const bytes = (
                await stat(join(variants, `${variant?.key ?? ''}-w${String(variant?.step)}-1.webp`))
            ).size
            expect(loaded.get(current)).toBe(bytes)
            // The card image never loads its file on a phone.
            expect(
                [...loaded.keys()].filter((path) => /\/wide-meadow\.png$/u.test(path)).length
            ).toBeLessThanOrEqual(1)
            console.warn(
                `phone at 390 px: ${[...loaded].map(([path, size]) => `${path.slice(path.lastIndexOf('/') - 8)} ${String(size)} B`).join(', ')}`
            )
        } finally {
            await context.close()
        }
    })
})
