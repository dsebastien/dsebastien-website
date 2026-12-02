import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
    FIXTURE_NOTE_TYPES,
    copyFixtureVault,
    makeContentStoreCopy,
    makeTestStores,
    type TestStores
} from '@dsebastien-website/testing'
import { fileNoteTypes, nodeDevice } from '../../plugin/src/publishing/node/device.ts'
import { plan, publish } from '../../plugin/src/publishing/tool.ts'
import { SEARCH_PATH } from '@dsebastien-website/resolver'
import { startServer, type Server } from '../server/serve.ts'
import { createWorker, type StaticFiles } from '../worker/worker.ts'

// The attachments of a note, from the vault to a served page (issue 35,
// SEAM-05 of the spec): the tool publishes notes with an image, an image of a
// deny list folder and a large video, the build makes their pages, and the
// plain server gives the files from the attachment storage, also a part of a
// file for a range request (HOST-05).
const SITE = fileURLToPath(new URL('..', import.meta.url))
const TIME = '2031-04-01T08:00:00Z'

const PLAN = '10 Garden/Garden plan.md'
const PLAN_FILE = '-/note/d3bc99e6071c5b92.html'
const TOUR = '10 Garden/Tool shed tour.md'
const TOUR_FILE = '-/note/527f278c31d27ad7.html'
/** A note that the test writes, with a video that the test makes. */
const POND = '10 Garden/Pond video.md'
const POND_FILE = '-/note/72764ed831b43958.html'
const VIDEO = 'Attachments/pond.mp4'
/** Three MiB of invented bytes: a large media file, never committed. */
const VIDEO_BYTES = Uint8Array.from({ length: 3 * 1024 * 1024 }, (_, index) => index % 251)

const IMAGE = 'Attachments/garden-plan.png'
const IMAGE_KEY = 'a9526809f9da4f3a083bceb07247ac2633b41de1ddf9cad8d37e0a518b550a33'
const IMAGE_URL = `/-/attachments/${IMAGE_KEY}/garden-plan.png`
const VIDEO_KEY = 'a1feacf0d812ba4d0b0e463ed45bbd583cea1de55c54693116754b30b5794745'
const VIDEO_URL = `/-/attachments/${VIDEO_KEY}/pond.mp4`
const DENIED_KEY = '86571f2b883d23bc5c95dc18aa3cef6077451c6f13a52c6f44373b667503c3a1'
/** A file whose kind is the name of a member of every object (issue 80). */
const ODD = 'Attachments/shed.constructor'
const ODD_BYTES = 'Invented bytes of a file with an odd name.\n'
const ODD_KEY = 'fc39dee91a025660efc6ef902ba1695ddfe24e3192e57c95081c3a010d28f5e2'
const ODD_URL = `/-/attachments/${ODD_KEY}/shed.constructor`
/**
 * A note that embeds a canvas (issue 160). Its entry lists the canvas, as an
 * older version of the tool wrote it and as a held update keeps it: a canvas
 * is no attachment, so the build shows the embed as plain text.
 */
const EMBED = '50 Field guide/Embeds/Embed of a canvas.md'
const EMBED_FILE = '-/note/f3d234b38903bb02.html'
const CANVAS = '50 Field guide/Bed layout.canvas'
const CANVAS_KEY = 'fd4bd178fbad7f98a3c17cf6c3b96409a06b46f284a6f8c11aa48faebdc7dad6'
/**
 * The entries of two canvases that a later tool writes (issue 161): one
 * published, with its cleaned canvas and an attachment, one unpublished. The
 * build has no page for a canvas yet, so no output names them.
 */
const CANVAS_ID = 'c0ffee00c0ffee00'
const OLD_CANVAS_ID = 'c0ffee00c0ffee01'
const CANVAS_TEXT = 'A text card of the cleaned canvas, invented'
const CANVAS_IMAGE_KEY = 'e'.repeat(64)
/** The marks of the canvases that no output may hold. */
const CANVAS_MARKS = [
    CANVAS_KEY,
    'North bed',
    '10 Garden/Compost basics',
    CANVAS_ID,
    OLD_CANVAS_ID,
    CANVAS_TEXT,
    CANVAS_IMAGE_KEY,
    'plot-of-the-board.png'
]

let stores: TestStores | undefined
let vault = ''
let outDir: string | undefined
let server: Server | undefined
let exitCode = -1

function outputPath(): string {
    if (outDir === undefined) {
        throw new Error('the output folder does not exist')
    }
    return outDir
}

function serverUrl(): string {
    if (server === undefined) {
        throw new Error('the server does not run')
    }
    return server.url
}

async function readOutput(path: string): Promise<string> {
    return await Bun.file(join(outputPath(), path)).text()
}

beforeAll(async () => {
    stores = await makeTestStores()
    vault = await copyFixtureVault(stores)
    await writeFile(join(vault, VIDEO), VIDEO_BYTES)
    await writeFile(join(vault, ODD), ODD_BYTES)
    await writeFile(
        join(vault, POND),
        '# Pond video\n\n![[pond.mp4]]\n\n![The plan of the plots](../Attachments/garden-plan.png)\n\n[[shed.constructor]]\n'
    )
    const contentStore = await makeContentStoreCopy(stores)
    const device = nodeDevice({
        noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
        vault,
        contentStore,
        attachmentStorage: stores.attachmentStorage
    })
    const planned = await plan(device, { include: [PLAN, TOUR, POND, EMBED] })
    await publish(device, planned.id, { time: TIME, device: 'garden-shed', face: 'plugin' })
    // The entry and the storage that an older version of the tool left: the
    // entry of the note lists the canvas, and the storage has its bytes.
    const manifest = join(contentStore, 'manifest')
    for (const name of await readdir(manifest)) {
        const text = await Bun.file(join(manifest, name)).text()
        if (text.includes(`"path": "${EMBED}"`)) {
            await writeFile(
                join(manifest, name),
                text.replace(
                    '"attachments": [],',
                    `"attachments": [{ "hash": "sha256:${CANVAS_KEY}", "link": "Bed layout.canvas", "path": "${CANVAS}", "size": 206 }],`
                )
            )
        }
    }
    await writeFile(
        join(stores.attachmentStorage, CANVAS_KEY),
        await Bun.file(join(vault, CANVAS)).bytes()
    )
    const canvasEntry = {
        attachments: [
            {
                hash: `sha256:${CANVAS_IMAGE_KEY}`,
                link: 'Attachments/plot-of-the-board.png',
                path: 'Attachments/plot-of-the-board.png',
                size: 4
            }
        ],
        cleanedHash: `sha256:${'1'.repeat(64)}`,
        cleaningVersion: 1,
        firstPublished: TIME,
        formerPaths: [],
        id: CANVAS_ID,
        lastPublished: TIME,
        links: [{ link: 'Attachments/plot-of-the-board.png', path: PLAN }],
        path: CANVAS,
        sourceHash: `sha256:${'2'.repeat(64)}`,
        state: 'published'
    }
    await writeFile(
        join(manifest, `${CANVAS_ID}.json`),
        `${JSON.stringify(canvasEntry)}
`
    )
    await writeFile(
        join(manifest, `${OLD_CANVAS_ID}.json`),
        `${JSON.stringify({ ...canvasEntry, id: OLD_CANVAS_ID, path: '50 Field guide/Old layout.canvas', state: 'unpublished', formerPaths: ['Old layout.canvas'] })}
`
    )
    await mkdir(join(contentStore, 'canvases', '50 Field guide'), { recursive: true })
    await writeFile(
        join(contentStore, 'canvases', CANVAS),
        `${JSON.stringify({ nodes: [{ id: 'a', type: 'text', text: CANVAS_TEXT, x: 0, y: 0, width: 1, height: 1 }] })}
`
    )
    await writeFile(join(stores.attachmentStorage, CANVAS_IMAGE_KEY), 'plot')

    // The output folder is inside the site, in a folder that git ignores.
    const cache = join(SITE, '.cache')
    await mkdir(cache, { recursive: true })
    outDir = await mkdtemp(join(cache, 'attachments-page-spec-'))
    const child = Bun.spawn(['bun', 'run', 'build', '--outDir', outDir], {
        cwd: SITE,
        env: { ...process.env, CONTENT_STORE: contentStore },
        stdout: 'ignore',
        stderr: 'ignore'
    })
    exitCode = await child.exited
    if (exitCode === 0) {
        server = await startServer({
            dist: outDir,
            port: 0,
            attachments: stores.attachmentStorage
        })
    }
}, 180_000)

afterAll(async () => {
    await server?.stop()
    // Remove only the folders that this test made.
    if (outDir !== undefined) {
        await rm(outDir, { recursive: true, force: true })
    }
    await stores?.remove()
})

describe('build of notes with attachments', () => {
    test('completes', () => {
        expect(exitCode).toBe(0)
    })

    // The first image of a page loads at once with a high priority (PERF-25, issue 47).
    test('shows an image with its width and its height', async () => {
        expect(await readOutput(PLAN_FILE)).toContain(
            `<img src="${IMAGE_URL}" alt="garden-plan.png" width="16" height="12" decoding="async" fetchpriority="high">`
        )
    })

    // GATE-42: the key of the locked shed is never uploaded, and its embed is plain text.
    test('shows an embed of a file of a deny list folder as plain text, with no address', async () => {
        const html = await readOutput(TOUR_FILE)
        expect(html).toContain(`<img src="${IMAGE_URL}"`)
        expect(html).toContain('<span class="not-published">shed-key.png</span>')
        expect(html).not.toContain(DENIED_KEY)
    })

    test('shows a video with the player of the browser', async () => {
        expect(await readOutput(POND_FILE)).toContain(
            `<video src="${VIDEO_URL}" controls preload="metadata"></video>`
        )
    })

    test('shows a Markdown image with its alternative text and its size', async () => {
        expect(await readOutput(POND_FILE)).toContain(
            `<img src="${IMAGE_URL}" alt="The plan of the plots" width="16" height="12" decoding="async" fetchpriority="high">`
        )
    })

    // Issue 160, business rule 5: a canvas is no attachment, also when an
    // entry still lists it. No output of the build names its file or holds
    // its text, and no address ends in .canvas.
    test('shows an embed of a canvas as plain text, also when the entry still lists the canvas', async () => {
        const html = await readOutput(EMBED_FILE)
        expect(html).toContain('<span class="not-published">Bed layout.canvas</span>')
        expect(html).not.toContain('/-/attachments/')
    })

    test('names the canvas in no output and gives no address that ends in .canvas', async () => {
        const files = (await readdir(outputPath(), { recursive: true })).map((file) =>
            file.replaceAll('\\', '/')
        )
        expect(files.filter((file) => file.toLowerCase().includes('canvas'))).toEqual([])
        const texts = files.filter((file) =>
            /\.(?:html|md|txt|json|xml|js|css|webmanifest)$/u.test(file)
        )
        expect(texts.length).toBeGreaterThan(0)
        const naming: string[] = []
        for (const file of texts) {
            const text = await readOutput(file)
            // The key of the canvas, the text of its text card and the vault
            // path of the note on its file card: only the bytes of the canvas
            // hold them.
            for (const mark of CANVAS_MARKS) {
                if (text.includes(mark)) {
                    naming.push(`${file}: ${mark}`)
                }
            }
            // An address: a link, a source, a place of a sitemap, the
            // destination of a Markdown link, or a hashed path.
            if (
                /(?:href|src)="[^"]*\.canvas"|<loc>[^<]*\.canvas<\/loc>|\]\([^)]*\.canvas\)|\/-\/attachments\/[^\s"')]*\.canvas/iu.test(
                    text
                )
            ) {
                naming.push(`${file}: an address that ends in .canvas`)
            }
        }
        expect(naming).toEqual([])
        const map = JSON.parse(await readOutput('-/resolver-map.json')) as Record<string, unknown>
        const addresses = Object.values(map).flatMap((part) =>
            typeof part === 'object' && part !== null ? Object.keys(part) : []
        )
        expect(addresses.length).toBeGreaterThan(0)
        expect(addresses.filter((address) => address.toLowerCase().endsWith('.canvas'))).toEqual([])
    })

    // Review of issue 160: every file of the output, also the binary ones.
    // The search index of Pagefind is compressed: each file is searched as it
    // is and, when it is gzip, decoded too.
    test('names the canvas in no byte of any output file, the compressed search index included', async () => {
        const files = (await readdir(outputPath(), { recursive: true, withFileTypes: true }))
            .filter((entry) => entry.isFile())
            .map((entry) => join(entry.parentPath, entry.name))
        expect(files.length).toBeGreaterThan(0)
        const naming: string[] = []
        let decoded = 0
        for (const file of files) {
            const bytes = await Bun.file(file).bytes()
            const forms = [bytes]
            if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
                forms.push(Bun.gunzipSync(bytes))
                decoded += 1
            }
            for (const form of forms) {
                const text = new TextDecoder('utf-8', { fatal: false }).decode(form)
                for (const mark of CANVAS_MARKS) {
                    if (text.includes(mark)) {
                        naming.push(`${file}: ${mark}`)
                    }
                }
                // The bundled scripts of the libraries name `this.canvas`: not a file.
                const content = !file.replaceAll('\\', '/').includes('/_astro/')
                const rest = text.replace(/Bed layout\.canvas/gu, '')
                if (content && /\.canva(?:s|%73)(?=["'<)\s?#]|$)/iu.test(rest)) {
                    naming.push(`${file}: a name that ends in .canvas`)
                }
            }
        }
        expect(decoded).toBeGreaterThan(0)
        expect(naming).toEqual([])
    })

    test('writes the hashed path of each attachment into the resolver map, and no file into the output', async () => {
        const map = JSON.parse(await readOutput('-/resolver-map.json')) as {
            attachments: Record<string, string>
        }
        expect(map.attachments).toEqual({
            [IMAGE_URL]: IMAGE_KEY,
            [ODD_URL]: ODD_KEY,
            [VIDEO_URL]: VIDEO_KEY
        })
        const files = await readdir(outputPath(), { recursive: true })
        expect(
            files.filter((file) =>
                [IMAGE_KEY, ODD_KEY, VIDEO_KEY].some((key) => file.includes(key))
            )
        ).toEqual([])
    })
})

describe('plain local server of attachments', () => {
    test('answers 200 with the bytes of an image, kept for a long time', async () => {
        const response = await fetch(`${serverUrl()}${IMAGE_URL}`)

        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toBe('image/png')
        expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
        expect(response.headers.get('accept-ranges')).toBe('bytes')
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(
            await Bun.file(join(vault, IMAGE)).bytes()
        )
    })

    test('answers a range request for a large video with that part only', async () => {
        const response = await fetch(`${serverUrl()}${VIDEO_URL}`, {
            headers: { range: 'bytes=1000000-1000999' }
        })

        expect(response.status).toBe(206)
        expect(response.headers.get('content-type')).toBe('video/mp4')
        expect(response.headers.get('content-range')).toBe(
            `bytes 1000000-1000999/${String(VIDEO_BYTES.length)}`
        )
        const part = new Uint8Array(await response.arrayBuffer())
        expect(part.length).toBe(1000)
        expect(part).toEqual(VIDEO_BYTES.slice(1000000, 1001000))
    })

    test('answers a range request for the end of a file, and for a part that runs past the end', async () => {
        const end = await fetch(`${serverUrl()}${VIDEO_URL}`, { headers: { range: 'bytes=-10' } })
        expect(end.status).toBe(206)
        expect(new Uint8Array(await end.arrayBuffer())).toEqual(VIDEO_BYTES.slice(-10))

        const past = await fetch(`${serverUrl()}${VIDEO_URL}`, {
            headers: { range: `bytes=${String(VIDEO_BYTES.length - 5)}-99999999` }
        })
        expect(past.status).toBe(206)
        expect((await past.arrayBuffer()).byteLength).toBe(5)
    })

    test('answers 416 for a range outside the file', async () => {
        const response = await fetch(`${serverUrl()}${VIDEO_URL}`, {
            headers: { range: `bytes=${String(VIDEO_BYTES.length)}-` }
        })

        expect(response.status).toBe(416)
        expect(response.headers.get('content-range')).toBe(`bytes */${String(VIDEO_BYTES.length)}`)
    })

    test('answers an SVG or any attachment with no right to run a script', async () => {
        const response = await fetch(`${serverUrl()}${IMAGE_URL}`)

        expect(response.headers.get('content-security-policy')).toContain('sandbox')
        expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    })

    // The kind comes from the end of the name, which can be the name of a
    // member of every object.
    test('answers a file of an unknown kind as plain bytes, also a kind named constructor', async () => {
        const response = await fetch(`${serverUrl()}${ODD_URL}`)

        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toBe('application/octet-stream')
        expect(await response.text()).toBe(ODD_BYTES)
    })

    test('answers 404 for a file that no page uses, and for a path that names a file itself', async () => {
        for (const path of [
            `/-/attachments/${DENIED_KEY}/shed-key.png`,
            `/-/attachments/${IMAGE_KEY}/other-name.png`,
            `/-/attachments/${CANVAS_KEY}/Bed%20layout.canvas`,
            `/-/attachments/${IMAGE_KEY}`,
            `/-/attachments/..%2F..%2Fpackage.json`
        ]) {
            const response = await fetch(`${serverUrl()}${path}`)
            expect(response.status, path).toBe(404)
        }
    })
})

// Issue 161, acceptance 1: a deployed site and Worker read a content store
// with the entry of a canvas and its cleaned canvas, and no output names it.
// The Worker is the one of the host (`createWorker`), on the static files of
// this build, with the attachment storage of the test.
describe('a site and a Worker with the entry of a canvas (issue 161)', () => {
    /** The Worker on the output of the build: a file by the exact path of its name, 404 else. */
    function worker(): (request: Request) => Promise<Response> {
        const files: StaticFiles = {
            async fetch(request) {
                const name = new URL(request.url).pathname
                    .split('/')
                    .map((part) => decodeURIComponent(part))
                    .join('/')
                const file = Bun.file(join(outputPath(), name))
                return (await file.exists())
                    ? new Response(file)
                    : new Response(null, { status: 404 })
            }
        }
        const host = createWorker({ report: () => undefined })
        return (request) => host.fetch(request, { ASSETS: files })
    }

    async function expectNothingOfTheCanvas(paths: readonly string[]): Promise<void> {
        const ask = worker()
        for (const path of paths) {
            for (const accept of ['text/html', 'text/markdown', '*/*']) {
                const response = await ask(
                    new Request(`https://notes.example.org${path}`, { headers: { accept } })
                )
                expect(response.status, `${path} ${accept}`).toBe(404)
                const body = await response.text()
                for (const mark of [...CANVAS_MARKS, '"nodes"', '"withheld"']) {
                    expect(body, `${path} ${accept}`).not.toContain(mark)
                }
            }
        }
    }

    test('the Worker gives no canvas data at the address of a canvas', async () => {
        await expectNothingOfTheCanvas([
            '/50+Field+guide/Bed+layout.canvas',
            '/50%20Field%20guide/Bed%20layout.canvas',
            '/50+field+guide/bed+layout.canvas',
            '/Bed+layout.canvas',
            '/50+Field+guide/Old+layout.canvas',
            '/-/md/50+Field+guide/Bed+layout.canvas.md',
            `/-/note/${CANVAS_ID}.html`,
            `/-/md/${CANVAS_ID}.md`
        ])
    })

    test('the Worker gives nothing for canvases/', async () => {
        await expectNothingOfTheCanvas([
            '/canvases/50%20Field%20guide/Bed%20layout.canvas',
            '/canvases/50+Field+guide/Bed+layout.canvas',
            '/canvases/',
            '/canvases'
        ])
    })

    test('the search index holds no path, no id and no card text of the canvas', async () => {
        // The title index and the full-text index of Pagefind (gzip).
        const search = join(outputPath(), ...SEARCH_PATH.split('/').filter((part) => part !== ''))
        const index = (await readdir(search, { recursive: true, withFileTypes: true }))
            .filter((entry) => entry.isFile() && !/\.(?:js|css)$/u.test(entry.name))
            .map((entry) => join(entry.parentPath, entry.name))
        let read = 0
        for (const file of index) {
            const bytes = await Bun.file(file).bytes()
            const text = new TextDecoder('utf-8', { fatal: false }).decode(
                bytes[0] === 0x1f && bytes[1] === 0x8b ? Bun.gunzipSync(bytes) : bytes
            )
            read += 1
            // The note that embeds the canvas writes its name as its own
            // text (`Bed layout.canvas`): the path and the id of the entry
            // never.
            for (const mark of [
                ...CANVAS_MARKS,
                'Old layout.canvas',
                '50 Field guide/Bed layout'
            ]) {
                expect(text, file).not.toContain(mark)
            }
        }
        expect(read).toBeGreaterThan(1)
    })
})

// URL-33: an attachment that the resolver map names and that the attachment
// storage lacks is a failure of the release, never "not found" (R46: a cleanup
// of another device can delete an upload). It runs last: it removes a file of
// the storage.
describe('plain local server of attachments with a broken storage', () => {
    test('answers 500 with no detail when the storage lacks a file of the map', async () => {
        if (stores === undefined) {
            throw new Error('the stores do not exist')
        }
        await rm(join(stores.attachmentStorage, VIDEO_KEY))
        const response = await fetch(`${serverUrl()}${VIDEO_URL}`)

        expect(response.status).toBe(500)
        expect(response.headers.get('cache-control')).toBe('no-store')
        // The server error page of the build, with no detail of the failure (NAV-20).
        const html = await response.text()
        expect(html).toContain('>Server error</h1>')
        expect(html).not.toContain(VIDEO_KEY)
        expect(html).not.toContain(stores.attachmentStorage)
    })
})
