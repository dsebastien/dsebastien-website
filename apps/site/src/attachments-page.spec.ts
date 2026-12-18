import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
    FIXTURE_NOTE_TYPES,
    copyFixtureVault,
    jsonCanvasFindings,
    makeContentStoreCopy,
    makeTestStores,
    type TestStores
} from '@dsebastien-website/testing'
import { fileNoteTypes, nodeDevice } from '../../plugin/src/publishing/node/device.ts'
import { plan, publish } from '../../plugin/src/publishing/tool.ts'
import { SEARCH_PATH } from '@dsebastien-website/resolver'
import { startServer, type Server } from '../server/serve.ts'
import { createWorker, type StaticFiles } from '../worker/worker.ts'
import { startSiteBuild } from './test-build.ts'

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
 * The entries of two canvases (issues 161 and 165): one published, with its
 * cleaned canvas and an attachment, one unpublished. The stored cleaned
 * canvas is stale on purpose: it still names a note that a takedown took out
 * of the manifest (the fixture note `Compost basics`), a note that the
 * manifest never had, a file that is no attachment of the canvas and a link
 * card with user information. The build filters it again on its manifest
 * (D5, the second guard): each of those cards is a chip, and no output holds
 * a path, a heading, a title or a text of them.
 */
const CANVAS_ID = 'c0ffee00c0ffee00'
const OLD_CANVAS_ID = 'c0ffee00c0ffee01'
const CANVAS_PAGE = '/50+Field+guide/Bed+layout.canvas'
const CANVAS_TEXT = 'A text card of the cleaned canvas, invented'
const CANVAS_IMAGE_KEY = 'e'.repeat(64)
const CANVAS_IMAGE = 'Attachments/plot-of-the-board.png'
const CANVAS_IMAGE_URL = `/-/attachments/${CANVAS_IMAGE_KEY}/plot-of-the-board.png`
/** The cleaned canvas of the store, stale: it names what this build does not publish. */
const STORED_CANVAS = {
    edges: [
        { fromNode: 'text', id: 'e1', label: 'feeds the beds', toNode: 'compost' },
        { fromNode: 'plan', id: 'e2', toNode: 'secret', toSide: 'left' }
    ],
    nodes: [
        {
            height: 600,
            id: 'group',
            label: 'North of the plot',
            type: 'group',
            width: 1300,
            x: -40,
            y: -60
        },
        { height: 120, id: 'text', text: CANVAS_TEXT, type: 'text', width: 300, x: 0, y: 0 },
        {
            file: '10 Garden/Compost basics.md',
            height: 200,
            id: 'compost',
            subpath: '#Compost basics',
            type: 'file',
            width: 300,
            x: 400,
            y: 0
        },
        { file: PLAN, height: 200, id: 'plan', type: 'file', width: 300, x: 0, y: 300 },
        {
            file: '10 Garden/Private shed plan.md',
            height: 200,
            id: 'secret',
            subpath: '#Costs of the shed',
            type: 'file',
            width: 300,
            x: 400,
            y: 300
        },
        { file: CANVAS_IMAGE, height: 200, id: 'image', type: 'file', width: 300, x: 800, y: 0 },
        {
            file: 'Attachments/secret-map-of-the-shed.png',
            height: 200,
            id: 'map',
            type: 'file',
            width: 300,
            x: 800,
            y: 300
        },
        {
            height: 80,
            id: 'link',
            type: 'link',
            url: 'https://gardener:hunter2@example.org/shed',
            width: 300,
            x: 0,
            y: 700
        }
    ]
}
/** The marks that no output may hold: the bytes of the canvas of the vault, and the cards that this build does not publish. */
const CANVAS_MARKS = [
    CANVAS_KEY,
    'North bed',
    '10 Garden/Compost basics',
    'A heap needs green matter',
    'wrung sponge',
    'Private shed plan',
    'Costs of the shed',
    'secret-map-of-the-shed',
    'hunter2',
    'gardener:',
    OLD_CANVAS_ID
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
                height: 12,
                link: CANVAS_IMAGE,
                path: CANVAS_IMAGE,
                size: 4,
                width: 16
            }
        ],
        cleanedHash: `sha256:${'1'.repeat(64)}`,
        cleaningVersion: 1,
        firstPublished: TIME,
        formerPaths: [],
        id: CANVAS_ID,
        lastPublished: TIME,
        links: [],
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
        `${JSON.stringify(STORED_CANVAS)}
`
    )
    await writeFile(join(stores.attachmentStorage, CANVAS_IMAGE_KEY), 'plot')

    // The output folder is inside the site, in a folder that git ignores.
    const cache = join(SITE, '.cache')
    await mkdir(cache, { recursive: true })
    outDir = await mkdtemp(join(cache, 'attachments-page-spec-'))
    const child = startSiteBuild(outDir, {
        env: { CONTENT_STORE: contentStore },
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
    // its text, and no address ends in .canvas. The canvas is published with
    // a page in this build, so the embed is its board with a link to that
    // page (issue 166, point 11 of "The build"), never a file.
    test('shows an embed of a canvas as its board, never as a file, also when the entry still lists the canvas', async () => {
        const html = await readOutput(EMBED_FILE)
        expect(html).toContain('data-cv-embed')
        expect(html).toContain(`<a href="${CANVAS_PAGE}">Open the canvas</a>`)
        expect(html).not.toContain('/-/attachments/')
    })

    // Issue 165, the second guard (D5): every output file, also the binary
    // ones; the search index of Pagefind is compressed: each file is searched
    // as it is and, when it is gzip, decoded too. The raw canvas is never an
    // attachment (issue 160), and the cards of the stale store that this
    // build does not publish leave nothing.
    test('holds no byte of the raw canvas and nothing of a card that this build does not publish, the compressed search index included', async () => {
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
                // No hashed path of a canvas: a canvas is no attachment.
                if (/\/-\/attachments\/[^\s"')]*\.canva(?:s|%73)/iu.test(text)) {
                    naming.push(`${file}: a hashed path of a canvas`)
                }
            }
        }
        expect(decoded).toBeGreaterThan(0)
        expect(naming).toEqual([])
    }, 60_000)

    test('shows the page of the canvas with its cards, and a chip for each card that this build does not publish', async () => {
        const html = await readOutput(`-/canvas/${CANVAS_ID}.html`)

        expect(html).toContain(CANVAS_TEXT)
        expect(html).toContain('North of the plot')
        expect(html).toContain('feeds the beds')
        expect(html).toContain(`<img src="${CANVAS_IMAGE_URL}"`)
        expect(html).toContain('href="/10+Garden/Garden+plan"')
        // The compost note, the private note, the map and the link card: four chips on the board.
        expect(html.match(/data-canvas-chip/gu)).toHaveLength(4)
        expect(html).not.toContain('"withheld"')
    })

    // Issue 189: the file of the canvas to download is made from the shown
    // canvas of this build, never from the stale store as it is: a withheld
    // card is left out with its edges and leaves no trace.
    test('writes the file of the canvas: JSON Canvas 1.0, the shown cards only, with nothing of a withheld card', async () => {
        const text = await readOutput(`-/canvas-file/${CANVAS_ID}.canvas`)
        expect(jsonCanvasFindings(text)).toEqual([])
        const file = JSON.parse(text) as {
            nodes: { id: string; type: string; url?: string }[]
            edges: unknown[]
        }
        expect(file.nodes.map((node) => [node.id, node.type, node.url])).toEqual([
            ['group', 'group', undefined],
            ['text', 'text', undefined],
            ['plan', 'link', 'https://notes.dsebastien.net/10+Garden/Garden+plan'],
            ['image', 'link', `https://notes.dsebastien.net${CANVAS_IMAGE_URL}`]
        ])
        // Both edges end on a withheld card.
        expect(file.edges).toEqual([])
        for (const mark of [...CANVAS_MARKS, 'feeds the beds', 'compost', 'secret', '"map"']) {
            expect(text).not.toContain(mark)
        }
    })

    test('links the page of the canvas to its file, with the name of the decision of the author', async () => {
        const html = await readOutput(`-/canvas/${CANVAS_ID}.html`)
        const link = /<a [^>]*data-canvas-download[^>]*>/u.exec(html)?.[0] ?? ''
        const day =
            /download="Bed layout \(notes\.dsebastien\.net (\d{4}-\d{2}-\d{2})\)\.canvas"/u.exec(
                link
            )?.[1]
        expect(day).toBeDefined()
        expect(link).toContain(
            `href="/-/canvas-file/50+Field+guide/Bed+layout.canvas?download=Bed%20layout%20(notes.dsebastien.net%20${day ?? ''}).canvas"`
        )
    })

    test('writes the hashed path of each attachment into the resolver map, and no file into the output', async () => {
        const map = JSON.parse(await readOutput('-/resolver-map.json')) as {
            attachments: Record<string, string>
        }
        expect(map.attachments).toEqual({
            [IMAGE_URL]: IMAGE_KEY,
            [ODD_URL]: ODD_KEY,
            [VIDEO_URL]: VIDEO_KEY,
            // The image of a file card of the canvas (issue 165).
            [CANVAS_IMAGE_URL]: CANVAS_IMAGE_KEY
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

// Issues 161 and 165: a deployed site and Worker read a content store with
// the entry of a canvas and its stale cleaned canvas. The Worker is the one
// of the host (`createWorker`), on the static files of this build, with the
// attachment storage of the test. The page of the canvas is the only answer
// with canvas data, and it holds nothing that the build does not publish.
describe('a site and a Worker with the entry of a canvas (issues 161 and 165)', () => {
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

    async function answers(path: string): Promise<
        {
            accept: string
            status: number
            type: string | null
            vary: string | null
            body: string
        }[]
    > {
        const ask = worker()
        const result = []
        for (const accept of ['text/html', 'text/markdown', '*/*']) {
            const response = await ask(
                new Request(`https://notes.example.org${path}`, { headers: { accept } })
            )
            result.push({
                accept,
                status: response.status,
                type: response.headers.get('content-type'),
                vary: response.headers.get('vary'),
                body: await response.text()
            })
        }
        return result
    }

    function expectNoMark(body: string, where: string): void {
        for (const mark of [...CANVAS_MARKS, '"nodes"', '"withheld"', '"fromNode"']) {
            expect(body, where).not.toContain(mark)
        }
    }

    // Issue 172 changed this test: a request that prefers Markdown gets the
    // Markdown form of the canvas (URL-11, D17); before it, HTML for every header.
    test('the address of the canvas gives its page, and its Markdown form to a request that prefers it', async () => {
        for (const answer of await answers(CANVAS_PAGE)) {
            expect(answer.status, answer.accept).toBe(200)
            expect(answer.type, answer.accept).toStartWith(
                answer.accept === 'text/markdown' ? 'text/markdown' : 'text/html'
            )
            expect(answer.vary, answer.accept).toBe('Accept')
            expect(answer.body).toContain(CANVAS_TEXT)
            expectNoMark(answer.body, answer.accept)
        }
    })

    test('the Markdown path gives the Markdown form of the shown canvas, with nothing of a withheld card', async () => {
        for (const answer of await answers('/-/md/50+Field+guide/Bed+layout.canvas.md')) {
            expect(answer.status, answer.accept).toBe(200)
            expect(answer.type, answer.accept).toBe('text/markdown; charset=utf-8')
            expect(answer.vary, answer.accept).toBeNull()
            expectNoMark(answer.body, answer.accept)
            // The header block comes first (issue 274), then the text of the canvas.
            expect(answer.body).toStartWith('---\nnote:\n  title: "Bed layout"\n')
            expect(answer.body).toContain('\n  content_class: "own"\n---\n# Bed layout\n')
            expect(answer.body).toContain('\n## North of the plot\n')
            expect(answer.body).toContain(`\n${CANVAS_TEXT}\n`)
            expect(answer.body).toContain(`](https://notes.dsebastien.net${CANVAS_IMAGE_URL})`)
            expect(answer.body).toContain(
                `- ${CANVAS_TEXT} -> Not published: feeds the beds\n- Garden plan -> Not published\n`
            )
        }
        for (const path of [
            '/-/md/50+Field+guide/Old+layout.canvas.md',
            '/-/md/Old+layout.canvas.md'
        ]) {
            for (const answer of await answers(path)) {
                expect(answer.status, `${path} ${answer.accept}`).toBe(410)
                expectNoMark(answer.body, path)
            }
        }
    })

    // Issue 189: the Worker and the plain server give the file of a published
    // canvas only, as a file to save; the other canvases answer as their pages.
    test('the file of the canvas is a file to save, for the published canvas only', async () => {
        const name = 'Bed layout (notes.example 2031-04-01).canvas'
        const path = `/-/canvas-file/50+Field+guide/Bed+layout.canvas?download=${encodeURIComponent(name)}`
        const file = await readOutput(`-/canvas-file/${CANVAS_ID}.canvas`)
        const local = await fetch(`${serverUrl()}${path}`)
        for (const answer of [
            ...(await answers(path)),
            {
                accept: 'the plain server',
                status: local.status,
                type: local.headers.get('content-type'),
                vary: local.headers.get('vary'),
                body: await local.text(),
                disposition: local.headers.get('content-disposition')
            }
        ]) {
            expect(answer.status, answer.accept).toBe(200)
            expect(answer.type, answer.accept).toBe('application/json; charset=utf-8')
            expect(answer.vary, answer.accept).toBeNull()
            expect(answer.body, answer.accept).toBe(file)
        }
        expect(local.headers.get('content-disposition')).toBe(
            `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name).replaceAll('(', '%28').replaceAll(')', '%29')}`
        )
        expect(local.headers.get('cache-control')).toBe('no-store')
        for (const [gone, status] of [
            ['/-/canvas-file/50+Field+guide/Old+layout.canvas', 410],
            ['/-/canvas-file/Old+layout.canvas', 410],
            ['/-/canvas-file/50+Field+guide/Nothing+here.canvas', 404],
            [`/-/canvas-file/${CANVAS_ID}.canvas`, 404],
            ['/-/canvas-file/50+field+guide/bed+layout.canvas', 404]
        ] as const) {
            const page = gone.slice('/-/canvas-file'.length)
            for (const answer of await answers(gone)) {
                expect(answer.status, `${gone} ${answer.accept}`).toBe(status)
                expectNoMark(answer.body, gone)
            }
            if (status === 410) {
                expect((await answers(page))[0]?.status, page).toBe(410)
            }
            expect((await fetch(`${serverUrl()}${gone}`)).status, gone).toBe(status)
        }
    })

    test('the variants of the address lead to the page; the unpublished canvas is gone', async () => {
        for (const path of [
            '/50%20Field%20guide/Bed%20layout.canvas',
            '/50+field+guide/bed+layout.canvas',
            '/Bed+layout.canvas'
        ]) {
            for (const answer of await answers(path)) {
                expect(answer.status, `${path} ${answer.accept}`).toBe(301)
                expectNoMark(answer.body, path)
            }
        }
        for (const answer of await answers('/50+Field+guide/Old+layout.canvas')) {
            expect(answer.status, answer.accept).toBe(410)
            expectNoMark(answer.body, answer.accept)
        }
    })

    test('no other address gives canvas data: no file of the store, no file of a note', async () => {
        for (const path of [
            `/-/note/${CANVAS_ID}.html`,
            `/-/md/${CANVAS_ID}.md`,
            `/-/canvas/${CANVAS_ID}.json`,
            '/canvases/50%20Field%20guide/Bed%20layout.canvas',
            '/canvases/50+Field+guide/Bed+layout.canvas',
            '/canvases/',
            '/canvases',
            `/-/attachments/${CANVAS_KEY}/Bed%20layout.canvas`,
            '/-/attachments/' + 'f'.repeat(64) + '/secret-map-of-the-shed.png'
        ]) {
            for (const answer of await answers(path)) {
                expect(answer.status, `${path} ${answer.accept}`).toBe(404)
                expect(answer.body, path).not.toContain(CANVAS_TEXT)
                expectNoMark(answer.body, path)
            }
        }
    })

    // Issue 173 changed this test: the published canvas is in the search (D18),
    // by its name and the text of its shown cards; before it, by nothing.
    test('the search index holds the shown cards of the canvas, and no path, no id and nothing of a withheld card', async () => {
        // The title index and the full-text index of Pagefind (gzip).
        const search = join(outputPath(), ...SEARCH_PATH.split('/').filter((part) => part !== ''))
        const index = (await readdir(search, { recursive: true, withFileTypes: true }))
            .filter((entry) => entry.isFile() && !/\.(?:js|css)$/u.test(entry.name))
            .map((entry) => join(entry.parentPath, entry.name))
        let read = 0
        const withText: string[] = []
        for (const file of index) {
            const bytes = await Bun.file(file).bytes()
            const text = new TextDecoder('utf-8', { fatal: false }).decode(
                bytes[0] === 0x1f && bytes[1] === 0x8b ? Bun.gunzipSync(bytes) : bytes
            )
            read += 1
            for (const mark of [
                ...CANVAS_MARKS,
                CANVAS_ID,
                'Old layout',
                'Old+layout',
                '50 Field guide/Bed layout'
            ]) {
                expect(text, file).not.toContain(mark)
            }
            if (text.includes(CANVAS_TEXT)) {
                withText.push(file)
                // The fragment of the page of the canvas: its list, with the
                // label of its group and its edge, not the words of its chips.
                expect(text).toContain('North of the plot')
                expect(text).toContain('feeds the beds')
                expect(text).not.toContain('Not published')
                expect(text.split(CANVAS_TEXT)).toHaveLength(2)
            }
        }
        expect(read).toBeGreaterThan(1)
        expect(withText).toHaveLength(1)
        expect(withText[0]?.replaceAll('\\', '/')).toContain('/pagefind/fragment/')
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
