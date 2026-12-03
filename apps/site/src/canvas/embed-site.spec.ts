import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { canonicalPath } from '@dsebastien-website/resolver'
import {
    FIXTURE_NOTE_TYPES,
    copyFixtureVault,
    makeContentStoreCopy,
    makeTestStores,
    type TestStores
} from '@dsebastien-website/testing'
import { fileNoteTypes, nodeDevice } from '../../../plugin/src/publishing/node/device.ts'
import { plan, publish, status } from '../../../plugin/src/publishing/tool.ts'
import { startServer, type Server } from '../../server/serve.ts'
import { oversizedPages } from '../budgets.ts'
import { inlineCodeOf } from '../page-policy.ts'

// The embed and the link of a canvas in a note (issue 166, D16), on a built
// site: the fixture vault, with invented notes and canvases that the test
// writes into its copy, and a stale content store. Invented names only.
const SITE = fileURLToPath(new URL('../..', import.meta.url))
const TIME = '2031-04-01T08:00:00Z'
const FOLDER = 'Canvas embeds'
const NEVER_SELECTED = '10 Garden/Winter plan (draft).md'
const GARDEN = '50 Field guide/Garden board.canvas'
const GARDEN_PAGE = canonicalPath(`${GARDEN}.md`)
const LOOP_PAGE = canonicalPath(`${FOLDER}/Loop.canvas.md`)
const STALE = `${FOLDER}/Stale board.canvas`
const GONE = `${FOLDER}/Gone board.canvas`
/** The text of the cards of the canvases that no output may hold. */
const SECRET = 'A card of a canvas that the build does not show, invented'

const NOTES: Record<string, string> = {
    'Two embeds.md':
        '# Two embeds\n\n![[Garden board.canvas]]\n\n![[Garden board.canvas|300]]\n\nText before ![[Garden board.canvas#The beds]] and after.\n\nA link to [[Garden board.canvas|the board]], [[garden BOARD.CANVAS]] and [the board](<../50 Field guide/Garden board.canvas>).\n',
    'Hidden embeds.md':
        '# Hidden embeds\n\n![[Hidden plan.canvas]]\n\n[[Hidden plan.canvas]] ![[Shed map.canvas]] ![[Odd.CANVAS]] ![[Stale board.canvas]] ![[Gone board.canvas]]\n',
    'Loop note.md': '# Loop note\n\n![[Loop.canvas]]\n',
    'Ampersand.md': '# Ampersand\n\n![[Beds & paths.canvas]]\n',
    'Huge embed.md': '# Huge embed\n\n![[Huge board.canvas]]\n'
}

const card = (id: string, text: string, x: number, y: number): object => ({
    id,
    type: 'text',
    text,
    x,
    y,
    width: 400,
    height: 120
})

/** Words that Brotli cannot make much smaller: the digits of a random walk. */
function noise(length: number, seed: number): string {
    let state = seed
    let text = ''
    while (text.length < length) {
        state = (state * 1103515245 + 12345) % 2147483648
        text += `${state.toString(36)} `
    }
    return text.slice(0, length).trim()
}

const CANVASES: Record<string, object> = {
    [`${FOLDER}/Loop.canvas`]: {
        nodes: [
            card('back', '![[Loop note]]', 0, 0),
            card('board', '![[Garden board.canvas]]', 500, 0)
        ],
        edges: []
    },
    [`${FOLDER}/Beds & paths.canvas`]: {
        nodes: [card('one', 'Paths between the beds', 0, 0)],
        edges: []
    },
    [`${FOLDER}/Hidden plan.canvas`]: { nodes: [card('h', SECRET, 0, 0)], edges: [] },
    [`${FOLDER}/Odd.CANVAS`]: { nodes: [card('o', SECRET, 0, 0)], edges: [] },
    '90 Locked Shed/Shed map.canvas': { nodes: [card('s', SECRET, 0, 0)], edges: [] },
    [`${FOLDER}/Huge board.canvas`]: {
        nodes: Array.from({ length: 1200 }, (_, index) =>
            card(
                `n${String(index)}`,
                noise(48, index + 1),
                (index % 40) * 440,
                Math.floor(index / 40) * 160
            )
        ),
        edges: []
    }
}

const PUBLISHED_CANVASES = [
    GARDEN,
    `${FOLDER}/Loop.canvas`,
    `${FOLDER}/Beds & paths.canvas`,
    `${FOLDER}/Huge board.canvas`
]

let stores: TestStores | undefined
let outDir = ''
let server: Server | undefined
let exitCode = -1

beforeAll(async () => {
    stores = await makeTestStores()
    const vault = await copyFixtureVault(stores)
    await mkdir(join(vault, FOLDER), { recursive: true })
    for (const [name, text] of Object.entries(NOTES)) {
        await writeFile(join(vault, FOLDER, name), text)
    }
    for (const [path, canvas] of Object.entries(CANVASES)) {
        await writeFile(join(vault, path), JSON.stringify(canvas))
    }
    const contentStore = await makeContentStoreCopy(stores)
    const device = nodeDevice({
        noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
        vault,
        contentStore,
        attachmentStorage: stores.attachmentStorage
    })
    const queue = await status(device)
    const planned = await plan(device, {
        include: [...queue.new.filter((path) => path !== NEVER_SELECTED), ...PUBLISHED_CANVASES]
    })
    await publish(device, planned.id, { time: TIME, device: 'garden-shed', face: 'plugin' })
    // A stale store: the stored canvas of a published canvas names a note that
    // this build does not publish; an unpublished canvas and a canvas with no
    // entry still have their stored files.
    const stored = join(contentStore, 'canvases', GARDEN)
    const garden = JSON.parse(await readFile(stored, 'utf8')) as { nodes: object[] }
    garden.nodes.push({
        file: NEVER_SELECTED,
        height: 100,
        id: 'stale',
        type: 'file',
        width: 200,
        x: 0,
        y: 900
    })
    await writeFile(stored, JSON.stringify(garden))
    const staleNode = { height: 100, id: 's', text: SECRET, type: 'text', width: 200, x: 0, y: 0 }
    await mkdir(join(contentStore, 'canvases', FOLDER), { recursive: true })
    for (const path of [STALE, GONE]) {
        await writeFile(
            join(contentStore, 'canvases', path),
            JSON.stringify({ edges: [], nodes: [staleNode] })
        )
    }
    await writeFile(
        join(contentStore, 'manifest', 'c0ffee00c0ffee02.json'),
        `${JSON.stringify({
            attachments: [],
            cleanedHash: `sha256:${'1'.repeat(64)}`,
            cleaningVersion: 1,
            firstPublished: TIME,
            formerPaths: [],
            id: 'c0ffee00c0ffee02',
            lastPublished: TIME,
            links: [],
            path: STALE,
            sourceHash: `sha256:${'2'.repeat(64)}`,
            state: 'unpublished'
        })}\n`
    )
    const cache = join(SITE, '.cache')
    await mkdir(cache, { recursive: true })
    outDir = await mkdtemp(join(cache, 'canvas-embed-'))
    const child = Bun.spawn(['bun', 'run', 'build', '--outDir', outDir], {
        cwd: SITE,
        env: { ...process.env, CONTENT_STORE: contentStore },
        stdout: 'ignore',
        stderr: 'inherit'
    })
    exitCode = await child.exited
    if (exitCode === 0) {
        server = await startServer({ dist: outDir, port: 0, attachments: stores.attachmentStorage })
    }
}, 600_000)

afterAll(async () => {
    await server?.stop()
    if (outDir !== '') await rm(outDir, { recursive: true, force: true })
    await stores?.remove()
})

async function pageOf(path: string): Promise<string> {
    if (server === undefined) throw new Error('the server does not run')
    const answer = await fetch(new URL(path, server.url))
    expect(answer.status).toBe(200)
    return await answer.text()
}

/** The HTML of the note body of a note page. */
async function bodyOf(note: string): Promise<string> {
    const page = await pageOf(canonicalPath(`${FOLDER}/${note}`))
    const start = /<article\b[^>]*\bdata-note-body\b[^>]*>/u.exec(page)
    if (start === null) throw new Error(`the page of ${note} has no note body`)
    return page.slice(start.index + start[0].length, page.lastIndexOf('</article>'))
}

function count(text: string, part: string): number {
    return text.split(part).length - 1
}

describe('the embed and the link of a canvas in a note (issue 166)', () => {
    test('the build completes', () => {
        expect(exitCode).toBe(0)
    })

    test('an embed is the board with a link to the page, with no button, no switch and no list', async () => {
        const body = await bodyOf('Two embeds.md')
        // `|300` and `#The beds` change nothing; the third embed leaves its paragraph.
        expect(count(body, 'data-cv-embed')).toBe(3)
        expect(count(body, `<a href="${GARDEN_PAGE}">Open the canvas</a>`)).toBe(3)
        expect(count(body, 'aria-label="The board of Garden board"')).toBe(3)
        expect(body).toContain('<p>Text before')
        for (const absent of [
            '<button',
            'type="radio"',
            'cv-list',
            'foreignObject',
            'data-cv-near',
            'data-cv-board'
        ]) {
            expect(body).not.toContain(absent)
        }
        // The far view: the titles of the cards, and the chips of the cards
        // that the page shows as chips (a note under a guard, a stale card).
        expect(body).toContain('>Compost')
        expect(count(body, 'data-canvas-chip')).toBe(6)
        for (const absent of ['Shed inventory', 'Winter plan', 'Locked Shed']) {
            expect(body).not.toContain(absent)
        }
    })

    test('a link to a canvas leads to its page, also in another letter case and as a Markdown link', async () => {
        const body = await bodyOf('Two embeds.md')
        expect(body).toContain(`<a href="${GARDEN_PAGE}">the board</a>`)
        expect(body).toContain(`<a href="${GARDEN_PAGE}">garden BOARD.CANVAS</a>`)
        expect(count(body, `href="${GARDEN_PAGE}"`)).toBe(6)
    })

    test('the page has no id two times, no style attribute, and the embed is outside the search', async () => {
        const page = await pageOf(canonicalPath(`${FOLDER}/Two embeds.md`))
        const ids = [...page.matchAll(/\sid="([^"]*)"/gu)].map((match) => match[1])
        expect(ids.length).toBeGreaterThan(0)
        expect(new Set(ids).size).toBe(ids.length)
        expect(() => inlineCodeOf(page)).not.toThrow()
        expect(page).toContain('data-cv-embed data-pagefind-ignore')
    })

    test('a canvas that the build does not show is plain text, and nothing of it reaches the output', async () => {
        const body = await bodyOf('Hidden embeds.md')
        expect(body).not.toContain('data-cv-embed')
        expect(body).not.toContain('<a ')
        expect(count(body, 'class="not-published"')).toBe(6)
        // Their addresses and the text of their cards: the note shows its own text only.
        const names = [
            'Hidden+plan',
            'Shed+map',
            '/Odd.CANVAS',
            'Stale+board',
            'Gone+board',
            SECRET
        ]
        const files = (await readdir(outDir, { recursive: true, withFileTypes: true })).filter(
            (entry) => entry.isFile()
        )
        for (const entry of files) {
            const bytes = await readFile(join(entry.parentPath, entry.name))
            const text = new TextDecoder().decode(
                bytes[0] === 0x1f && bytes[1] === 0x8b ? Bun.gunzipSync(bytes) : bytes
            )
            for (const name of names) {
                expect(`${entry.name}: ${String(text.includes(name))}`).toBe(`${entry.name}: false`)
            }
        }
    }, 60_000)

    test('a canvas whose card embeds the note back: the note shows the board, the card a link', async () => {
        const body = await bodyOf('Loop note.md')
        expect(count(body, 'data-cv-embed')).toBe(1)
        const canvas = await pageOf(LOOP_PAGE)
        expect(canvas).not.toContain('data-cv-embed')
        // A board never holds a board: in a card, the embed of a canvas is a link.
        expect(canvas).toContain(`<a href="${LOOP_PAGE}">Loop.canvas</a>`)
        expect(canvas).toContain(`<a href="${GARDEN_PAGE}">Garden board.canvas</a>`)
        expect(canvas).not.toContain('data-canvas-chip')
    })

    test('a canvas with an ampersand in its name is escaped', async () => {
        const body = await bodyOf('Ampersand.md')
        expect(count(body, 'data-cv-embed')).toBe(1)
        expect(body).toContain('aria-label="The board of Beds &#x26; paths"')
        expect(body).toContain(`href="${canonicalPath(`${FOLDER}/Beds & paths.canvas.md`)}"`)
    })

    test('a note page above the HTML budget because of its embed gives the warning of the build', async () => {
        const pages = (await oversizedPages(outDir)).map((page) => page.page)
        expect(pages).toEqual([
            `https://notes.dsebastien.net${canonicalPath(`${FOLDER}/Huge embed.md`)}`
        ])
    }, 60_000)
})
