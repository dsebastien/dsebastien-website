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
import { fileNoteTypes, nodeDevice } from '../../../plugin/src/publishing/node/device.ts'
import { plan, publish } from '../../../plugin/src/publishing/tool.ts'

// The attack review of issue 175 on a built site: a published canvas whose
// text cards are one embed that cannot show (a chip), and one card whose
// embed is beside an Obsidian comment on its own line. The invented marker
// words of these cards must reach no file of the output. Invented names only.
const SITE = fileURLToPath(new URL('../..', import.meta.url))
const TIME = '2031-04-01T08:00:00Z'
const PLAN = '10 Garden/Garden plan.md'
const CANVAS = '50 Field guide/Moss board.canvas'
const CANVAS_ID = 'c0ffee00c0ffee75'

const box = { height: 100, width: 200 }
/** The chipped cards: each marker word is a name that this build does not publish. */
const CHIPPED = {
    Vexmarrow: '![[Private/Vexmarrow ledger#Qorvane heading|Tulvine alias]]',
    Glimmerhusk: '![[Glimmerhusk sketch.png|300]]',
    Pellucid: '![[Pellucid view.base]]',
    Sorrelgate: '![[Sorrelgate board.canvas]]',
    Brakkenmoor: '![Brakkenmoor](Private/Brakkenmoor%20map.png)'
}
/** A card whose one visible content is an embed of a note that is not published, with a comment line. */
const COMMENTED = '%%a note to self%%\n![[Zelkovane plan]]'

const STORED = {
    edges: [
        { fromNode: 'n0', id: 'e0', label: 'EDGELABEL', toNode: 'n1' },
        { fromNode: 'n1', id: 'e1', toNode: 'n2' },
        { fromNode: 'c', id: 'ec', toNode: 'p' }
    ],
    nodes: [
        ...Object.values(CHIPPED).map((text, index) => ({
            ...box,
            id: `n${String(index)}`,
            text,
            type: 'text',
            x: 0,
            y: index * 200
        })),
        { ...box, id: 'c', text: COMMENTED, type: 'text', x: 0, y: 2000 },
        { ...box, id: 'p', text: 'Plain words', type: 'text', x: 0, y: 2200 }
    ]
}

let stores: TestStores | undefined
let outDir = ''
let exitCode = -1
let read: Promise<{ name: string; text: string }[]> | undefined

function outputFiles(): Promise<{ name: string; text: string }[]> {
    read ??= readOutput()
    return read
}

async function readOutput(): Promise<{ name: string; text: string }[]> {
    const files = (await readdir(outDir, { recursive: true, withFileTypes: true })).filter(
        (entry) => entry.isFile()
    )
    const result = []
    for (const entry of files) {
        const path = join(entry.parentPath, entry.name)
        const bytes = await Bun.file(path).bytes()
        const decode = (form: Uint8Array): string =>
            new TextDecoder('utf-8', { fatal: false }).decode(form)
        const name = path.slice(outDir.length + 1).replaceAll('\\', '/')
        result.push({ name, text: decode(bytes) })
        if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
            result.push({ name: `${name} (gunzip)`, text: decode(Bun.gunzipSync(bytes)) })
        }
    }
    return result
}

/** The output files that hold one of the marks, in any letter case. */
async function namingFiles(marks: readonly string[]): Promise<string[]> {
    return (await outputFiles())
        .filter((file) => {
            const text = file.text.toLowerCase()
            return marks.some((mark) => text.includes(mark.toLowerCase()))
        })
        .map((file) => file.name)
}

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
    const planned = await plan(device, { include: [PLAN] })
    await publish(device, planned.id, { time: TIME, device: 'garden-shed', face: 'plugin' })
    const manifest = join(contentStore, 'manifest')
    const entry = {
        attachments: [],
        cleanedHash: `sha256:${'1'.repeat(64)}`,
        cleaningVersion: 1,
        firstPublished: TIME,
        formerPaths: [],
        id: CANVAS_ID,
        lastPublished: TIME,
        // A link of a text card to a note that is not published keeps its item.
        links: [
            { link: 'Private/Vexmarrow ledger', path: 'Private/Vexmarrow ledger.md' },
            { link: 'Zelkovane plan', path: 'Private/Zelkovane plan.md' }
        ],
        path: CANVAS,
        sourceHash: `sha256:${'2'.repeat(64)}`,
        state: 'published'
    }
    await writeFile(join(manifest, `${CANVAS_ID}.json`), `${JSON.stringify(entry)}\n`)
    await mkdir(join(contentStore, 'canvases', '50 Field guide'), { recursive: true })
    await writeFile(join(contentStore, 'canvases', CANVAS), JSON.stringify(STORED))
    const cache = join(SITE, '.cache')
    await mkdir(cache, { recursive: true })
    outDir = await mkdtemp(join(cache, 'canvas-attack-175-'))
    const child = Bun.spawn(['bun', 'run', 'build', '--outDir', outDir], {
        cwd: SITE,
        env: { ...process.env, CONTENT_STORE: contentStore },
        stdout: 'ignore',
        stderr: 'ignore'
    })
    exitCode = await child.exited
}, 600_000)

afterAll(async () => {
    if (outDir !== '') await rm(outDir, { recursive: true, force: true })
    await stores?.remove()
})

describe('a built site with chipped text cards (issue 175)', () => {
    test('completes', () => {
        expect(exitCode).toBe(0)
    })

    test('the page and the Markdown form show one chip for each chipped card', async () => {
        const files = await outputFiles()
        const page = files.find((file) => file.name === `-/canvas/${CANVAS_ID}.html`)?.text ?? ''
        const markdown = files.find((file) => file.name === `-/md/${CANVAS_ID}.md`)?.text ?? ''
        // The chipped cards and the card COMMENTED: its comment line counts
        // for nothing, so it is a chip too (point 3 of "The build").
        const count = Object.keys(CHIPPED).length + 1
        expect(page.split('data-canvas-chip').length - 1).toBe(count)
        expect(markdown.match(/^Not published$/gmu)).toHaveLength(count)
        expect(markdown).toContain('- Not published -> Not published: EDGELABEL\n')
        expect(markdown).toContain('- Not published -> Plain words\n')
    })

    test('no marker word, heading, alias, size or folder of a chipped card reaches any output file', async () => {
        const marks = [...Object.keys(CHIPPED), 'Qorvane', 'Tulvine']
        expect(await namingFiles(marks)).toEqual([])
        // The folder, in its exact case (the service worker says `private`).
        const folder = (await outputFiles()).filter((file) =>
            ['Private/', 'Private%2F'].some((mark) => file.text.includes(mark))
        )
        expect(folder.map((file) => file.name)).toEqual([])
    })

    test('a comment line beside a lone embed of a note that is not published does not stop the chip', async () => {
        // The conversion of a note drops the comment (REN-03): what the card
        // shows is one embed that cannot show, so it is a chip (point 3 of
        // "The build"). On 46fcbdf2 the name of the note is on the page, in
        // the list, in the Markdown form, on the edge and in the search index.
        expect(await namingFiles(['Zelkovane'])).toEqual([])
    })
})
