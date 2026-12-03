import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
    FIXTURE_NOTE_TYPES,
    copyFixtureVault,
    makeContentStoreCopy,
    makeTestStores,
    type TestStores
} from '@dsebastien-website/testing'
import { fileNoteTypes, nodeDevice } from '../../../plugin/src/publishing/node/device.ts'
import { plan, publish, status } from '../../../plugin/src/publishing/tool.ts'

// The site of the attack review of issue 166 (the embed and the link of a
// canvas in a note): the fixture vault with invented notes and canvases
// written into its copy, published, and a content store made stale by hand
// after the publication. The build spec and the UI test of the review both
// build it. Invented names only.

export const SITE = fileURLToPath(new URL('../..', import.meta.url))
export const TIME = '2031-04-01T08:00:00Z'
export const FOLDER = 'Embed attacks'
export const NEVER_SELECTED = '10 Garden/Winter plan (draft).md'
export const HIDDEN_NOTE = `${FOLDER}/Hidden note.md`
export const POND = `${FOLDER}/Pond map.canvas`
export const INNER = `${FOLDER}/Pond inner.canvas`
export const ODD = `${FOLDER}/Lily & 'reed' 🌱.canvas`
export const TWIN = `${FOLDER}/Twin.canvas`
export const WIDE = `${FOLDER}/Wide pond.canvas`
export const TALL = `${FOLDER}/Tall pond.canvas`
export const SHADOW = `${FOLDER}/Shadow.canvas`
export const REMOVED = `${FOLDER}/Removed pond.canvas`
export const SHADOW_ID = 'c0ffee00c0ffee66'
export const REMOVED_ID = 'c0ffee00c0ffee67'

/** The text of the canvases that the build must never show. */
export const SECRET = 'Sunken key under the third stone, invented'

const card = (id: string, text: string, x: number, y: number, width = 300): object => ({
    id,
    type: 'text',
    text,
    x,
    y,
    width,
    height: 120
})
const file = (id: string, path: string, x: number, y: number): object => ({
    id,
    type: 'file',
    file: path,
    x,
    y,
    width: 300,
    height: 120
})

/** Words that Brotli cannot make much smaller. */
function noise(length: number, seed: number): string {
    let state = seed
    let text = ''
    while (text.length < length) {
        state = (state * 1103515245 + 12345) % 2147483648
        text += `${state.toString(36)} `
    }
    return text.slice(0, length).trim()
}

const NOTE = (title: string, body: string, type = true): string =>
    `---\n${type ? 'tags:\n  - type/note\n' : ''}created: 2031-04-01T07:00\nupdated: 2031-04-01T07:00\n---\n\n# ${title}\n\n${body}\n`

/** The notes that the publication selects, by vault path. */
export const NOTES: Record<string, string> = {
    [`${FOLDER}/Forms.md`]: NOTE(
        'Forms',
        [
            '- Wiki: [[Pond map.canvas]]',
            '- Alias: [[Pond map.canvas|the pond alias]]',
            '- Folder: [[Embed attacks/Pond map.canvas]]',
            '- Part: [[Pond map.canvas#The water]]',
            '- Markdown: [md pond](Pond%20map.canvas)',
            '- Angle: [md angle](<Pond map.canvas>)',
            '- Encoded folder: [md folder](Embed%20attacks/Pond%20map.canvas)',
            '- Upper ending: [[Pond map.CANVAS]]',
            "- Odd: [[Lily & 'reed' 🌱.canvas]]",
            "- Odd embed: ![[Lily & 'reed' 🌱.canvas]]",
            '- Twin note: [[Twin]]',
            '- Twin canvas: [[Twin.canvas]]',
            '- Shadow: [[Shadow.canvas|shadow link]]',
            '- Shadow embed: ![[Shadow.canvas]]',
            '- Sized: ![[Pond inner.canvas|300]]'
        ].join('\n')
    ),
    [`${FOLDER}/Places.md`]: NOTE(
        'Places',
        [
            '## Look ![[Pond inner.canvas]]',
            '',
            '> [!note] A callout',
            '> ![[Pond inner.canvas]]',
            '',
            '> ![[Pond inner.canvas]]',
            '',
            '| A cell |',
            '| --- |',
            '| ![[Pond inner.canvas]] |',
            '',
            '- **![[Pond inner.canvas]]**',
            '',
            'A footnote[^1].',
            '',
            '[^1]: ![[Pond inner.canvas]]'
        ].join('\n')
    ),
    [`${FOLDER}/In list.md`]: NOTE('In list', '- ![[Pond map.canvas]]'),
    [`${FOLDER}/Property link.md`]: `---\ntags:\n  - type/note\nrelated: "[[Pond map.canvas]]"\nhidden: "[[Secret pond.canvas]]"\n---\n\n# Property link\n\nA note with links in its properties.\n`,
    [`${FOLDER}/Hidden.md`]: NOTE(
        'Hidden',
        [
            '![[Secret pond.canvas]]',
            '',
            '[[Secret pond.canvas|a hidden board]] ![[Locked pond.canvas]] ![[Upper pond.CANVAS]] ![[Removed pond.canvas]] ![[Nowhere pond.canvas]]',
            '',
            '- ![[Secret pond.canvas]]'
        ].join('\n'),
        false
    ),
    [`${FOLDER}/Chain A.md`]: NOTE('Chain A', '![[Chain B]]'),
    [`${FOLDER}/Chain B.md`]: NOTE('Chain B', 'Before the board.\n\n![[Pond map.canvas]]'),
    [`${FOLDER}/Loop back.md`]: NOTE('Loop back', 'The loop starts here.\n\n![[Pond map.canvas]]'),
    [`${FOLDER}/Thirty.md`]: NOTE(
        'Thirty',
        [
            '## e1-cv-bg-1',
            '',
            ...Array.from({ length: 30 }, () => '![[Pond map.canvas]]\n'),
            '## e30-cv-bg-1',
            '',
            'The end.'
        ].join('\n')
    ),
    [`${FOLDER}/Big.md`]: NOTE('Big', 'A large board.\n\n![[Wide pond.canvas]]'),
    [`${FOLDER}/Tall.md`]: NOTE('Tall', 'A tall board.\n\n![[Tall pond.canvas]]\n\nThe end.'),
    [`${FOLDER}/Twin.md`]: NOTE('Twin', 'The twin note.'),
    [`${FOLDER}/Garden embed.md`]: NOTE(
        'Garden embed',
        'The board of the garden.\n\n![[Garden board.canvas]]\n\nThe end.'
    ),
    [`${FOLDER}/Shadow.canvas.md`]: NOTE('Shadow.canvas', 'A note with the name of a canvas.'),
    ['Elsewhere/Near.md']: NOTE('Near', '![[Pond map.canvas]]')
}

/** The notes of the vault that the publication does not select. */
const UNSELECTED_NOTES: Record<string, string> = {
    [HIDDEN_NOTE]: NOTE('Hidden note', SECRET)
}

const pond = {
    nodes: [
        {
            id: 'g',
            type: 'group',
            label: 'The water',
            background: 'Attachments/wide-meadow.png',
            backgroundStyle: 'cover',
            x: -40,
            y: -40,
            width: 1400,
            height: 700
        },
        card('t1', 'Lilies float here', 0, 0),
        file('w', NEVER_SELECTED, 400, 0),
        file('k', '90 Locked Shed/Shed inventory.md', 800, 0),
        file('inner', INNER, 0, 200),
        file('sec', `${FOLDER}/Secret pond.canvas`, 400, 200),
        card('emb', '![[Secret pond.canvas]]', 800, 200),
        card('emb2', '![[Pond inner.canvas]]', 0, 400),
        {
            id: 'bad',
            type: 'link',
            url: 'https://user@example.org/x',
            x: 400,
            y: 400,
            width: 300,
            height: 120
        },
        {
            id: 'ok',
            type: 'link',
            url: 'https://example.org/pond',
            x: 800,
            y: 400,
            width: 300,
            height: 120
        },
        file('note', `${FOLDER}/Loop back.md`, 0, 800)
    ],
    edges: [
        { id: 'e1', fromNode: 't1', toNode: 'w', label: 'to the withheld' },
        { id: 'e2', fromNode: 'inner', toNode: 'ok', label: 'skips' }
    ]
}

/** The canvases of the vault, by vault path. */
export const CANVASES: Record<string, object> = {
    [POND]: pond,
    [INNER]: { nodes: [card('s', 'Inner stones', 0, 0)], edges: [] },
    [ODD]: { nodes: [card('o', 'Odd name card', 0, 0)], edges: [] },
    [TWIN]: { nodes: [card('tw', 'Twin canvas card', 0, 0)], edges: [] },
    [`${FOLDER}/Secret pond.canvas`]: { nodes: [card('x', SECRET, 0, 0)], edges: [] },
    ['Elsewhere/Pond map.canvas']: { nodes: [card('x', SECRET, 0, 0)], edges: [] },
    ['90 Locked Shed/Locked pond.canvas']: { nodes: [card('x', SECRET, 0, 0)], edges: [] },
    [`${FOLDER}/Upper pond.CANVAS`]: { nodes: [card('x', SECRET, 0, 0)], edges: [] },
    [WIDE]: {
        nodes: Array.from({ length: 400 }, (_, index) =>
            card(
                `n${String(index)}`,
                noise(48, index + 1),
                (index % 20) * 340,
                Math.floor(index / 20) * 160
            )
        ),
        edges: []
    },
    [TALL]: {
        nodes: Array.from({ length: 40 }, (_, index) =>
            card(`t${String(index)}`, `Step ${String(index)}`, 0, index * 160)
        ),
        edges: []
    }
}

/** The canvas of the fixture vault. */
export const GARDEN = '50 Field guide/Garden board.canvas'

export const PUBLISHED_CANVASES = [POND, INNER, ODD, TWIN, WIDE, TALL, GARDEN]

export interface EmbedAttackSite {
    stores: TestStores
    contentStore: string
    /** The id of a published or stored canvas, by its vault path. */
    idOf(vaultPath: string): Promise<string>
}

const entry = (id: string, path: string, state: string): string =>
    `${JSON.stringify({
        attachments: [],
        cleanedHash: `sha256:${'1'.repeat(64)}`,
        cleaningVersion: 1,
        firstPublished: TIME,
        formerPaths: [],
        id,
        lastPublished: TIME,
        links: [],
        path,
        sourceHash: `sha256:${'2'.repeat(64)}`,
        state
    })}\n`

/** Publishes the vault of the review, makes the store stale, and builds the site into `outDir`. Gives the exit code of the build. */
export async function buildEmbedAttackSite(
    outDir: string,
    extra: (vault: string) => Promise<string[]> = () => Promise.resolve([])
): Promise<{ site: EmbedAttackSite; exitCode: number }> {
    const stores = await makeTestStores()
    const vault = await copyFixtureVault(stores)
    const write = async (path: string, text: string): Promise<void> => {
        await mkdir(dirname(join(vault, path)), { recursive: true })
        await writeFile(join(vault, path), text)
    }
    for (const [path, text] of Object.entries({ ...NOTES, ...UNSELECTED_NOTES })) {
        await write(path, text)
    }
    for (const [path, canvas] of Object.entries(CANVASES)) {
        await write(path, JSON.stringify(canvas))
    }
    const more = await extra(vault)
    const contentStore = await makeContentStoreCopy(stores)
    const device = nodeDevice({
        noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
        vault,
        contentStore,
        attachmentStorage: stores.attachmentStorage
    })
    const queue = await status(device)
    const planned = await plan(device, {
        include: [
            ...queue.new.filter((path) => path !== NEVER_SELECTED && path !== HIDDEN_NOTE),
            ...PUBLISHED_CANVASES,
            ...more
        ]
    })
    await publish(device, planned.id, { time: TIME, device: 'garden-shed', face: 'plugin' })
    // The stale store: the stored Pond map names a note that this build does
    // not publish; a published canvas whose address a note has; an
    // unpublished canvas whose stored file is still there.
    const stored = join(contentStore, 'canvases', POND)
    const cleaned = JSON.parse(await readFile(stored, 'utf8')) as { nodes: object[] }
    cleaned.nodes.push({ ...file('stale', HIDDEN_NOTE, 400, 800) })
    await writeFile(stored, JSON.stringify(cleaned))
    const secretCanvas = JSON.stringify({ edges: [], nodes: [card('x', SECRET, 0, 0)] })
    await writeFile(join(contentStore, 'canvases', SHADOW), secretCanvas)
    await writeFile(join(contentStore, 'canvases', REMOVED), secretCanvas)
    const manifest = join(contentStore, 'manifest')
    await writeFile(join(manifest, `${SHADOW_ID}.json`), entry(SHADOW_ID, SHADOW, 'published'))
    await writeFile(join(manifest, `${REMOVED_ID}.json`), entry(REMOVED_ID, REMOVED, 'unpublished'))
    const child = Bun.spawn(['bun', 'run', 'build', '--outDir', outDir], {
        cwd: SITE,
        env: { ...process.env, CONTENT_STORE: contentStore },
        stdout: 'ignore',
        stderr: 'ignore'
    })
    const exitCode = await child.exited
    const idOf = async (vaultPath: string): Promise<string> => {
        for (const name of await readdir(manifest)) {
            const read = JSON.parse(await readFile(join(manifest, name), 'utf8')) as {
                path: string
                id: string
            }
            if (read.path === vaultPath) return read.id
        }
        throw new Error(`no entry of ${vaultPath}`)
    }
    return { site: { stores, contentStore, idOf }, exitCode }
}
