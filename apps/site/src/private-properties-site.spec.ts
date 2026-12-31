import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliDecompressSync } from 'node:zlib'
import { canonicalPath, DEPLOYMENT_RECORD_FILE, markdownPath } from '@dsebastien-website/resolver'
import {
    copyFixtureVault,
    FIXTURE_CANVASES,
    FIXTURE_NOTE_TYPES,
    makeContentStoreCopy,
    makeMemoryStores,
    testDevice,
    type TestStores
} from '@dsebastien-website/testing'
import { fileNoteTypes } from '../../plugin/src/publishing/node/device.ts'
import { plan, publish, status } from '../../plugin/src/publishing/tool.ts'
import { createMcpServer, MCP_PATH } from '../worker/mcp/server.ts'
import { createWorker } from '../worker/worker.ts'
import { startSiteBuild } from './test-build.ts'

// The private properties are in no output of the site (issue 6, R217, TEST-26):
// a gate of a release. The site is built two times, from the same invented
// vault with the private properties and without them, as if they were never
// written. The two outputs must be the same in every byte: so no link, no
// related note, no order and no number tells that a note has one. A second
// check looks for the names and the values in every file, also unpacked.
//
// The store of these two sites has no list of private properties, so the list
// is the one of the start. A third site has a list that the author made: it
// hides another property, and it shows the ones that are not in the list. The
// first site is built after it on the same cache of Astro, so the entries that
// this cache keeps of the notes come from the other list.
const SITE = fileURLToPath(new URL('..', import.meta.url))

const GAMES = '20 Library/20.06 Games'
const BEEHIVE = `${GAMES}/Beehive.md`
const HEDGEROW = `${GAMES}/Hedgerow.md`
const TABLE = `${GAMES}/Games table.canvas`
const PERSON = '30 People/Wendel Quillon (Person).md'
const RECEIPT = 'Attachments/mirabelwort.pdf'
const QUINCE_CART = `${GAMES}/Quince cart.md`

/** The made-up words of the private values: no other text of the vault holds one. */
const SECRETS = [
    'vexleytarn',
    'hollowmere',
    'dunnockmill',
    'mirabelwort',
    'quernstone',
    'tamsinwick'
]

/** The private properties when no list is in the configuration (R218). */
const PRIVATE_PROPERTIES = ['lent_to', 'pledged_via']

/** The property that the list of the third site hides: its name and its value, in small letters. */
const ROW_MARK = ['row mark', 'brackenfold']

/** The names of the private properties as the panel of the properties shows a name. */
const SHOWN_NAMES = ['lent to', 'pledged via']

/** A file of a vault: its lines, and the lines of its private properties, which start with `P `. */
const ADDED: Readonly<Record<string, readonly string[]>> = {
    [PERSON]: ['An invented miller who plays on Sundays.'],
    // A plain text, a list with a link to an attachment, and a public property around them.
    [BEEHIVE]: [
        '---',
        'designers:',
        '  - Cleo Marsh',
        'P lent_to: Osmund Vexleytarn',
        'P pledged_via:',
        'P   - Perpetua Hollowmere',
        'P   - "[[mirabelwort.pdf]]"',
        'rating: 8',
        'Row mark: Brackenfold',
        '---',
        '',
        '# Beehive',
        '',
        'A game about bees, for two players.'
    ],
    // A link to a published note, in another letter case.
    [HEDGEROW]: [
        '---',
        'P Lent_To: "[[Wendel Quillon (Person)|dunnockmill]]"',
        'designers: Cleo Marsh',
        '---',
        '',
        '# Hedgerow',
        '',
        '![[Beehive]]'
    ],
    // No other property: the two lines around them leave too.
    [`${GAMES}/Orchard row.md`]: [
        'P ---',
        'P lent_to: ',
        'P pledged_via: "Quernstone"',
        'P ---',
        '# Orchard row',
        '',
        'A game about apples.',
        '',
        '---',
        '',
        'It takes an hour.'
    ],
    // A private property inside another one: the build writes the properties
    // again, in the form that the public lines have here.
    [QUINCE_CART]: [
        '---',
        'designers:',
        '  - "Cleo Marsh"',
        'copies:',
        '  - shelf: "the shelf of the porch"',
        'P     lent_to: Tamsinwick # since May',
        '    box: 2',
        'rating: 7',
        '---',
        '',
        '# Quince cart',
        '',
        'A game about a market.'
    ]
}

/** A note whose properties the site cannot read: its page is left out, with a private property or without. */
const UNREADABLE = `${GAMES}/Locked box.md`
const UNREADABLE_TEXT = '\n# Locked box\n\nA game that no page shows.\n'

const BOARD = JSON.stringify({
    nodes: [{ id: 'game', type: 'file', file: BEEHIVE, x: 0, y: 0, width: 400, height: 300 }],
    edges: []
})

/** One vault, its content store and its built site. */
interface Built {
    readonly stores: TestStores
    readonly contentStore: string
    readonly dir: string
    readonly exitCode: number
}

const made: { stores: TestStores[]; folders: string[] } = { stores: [], folders: [] }
let hidden: Built | undefined
let bare: Built | undefined
let listed: Built | undefined

/** A content store with the invented games, and the folder of its sites. */
interface Published {
    readonly stores: TestStores
    readonly contentStore: string
    readonly folder: string
}

/** Publishes the vault with the invented games. */
async function published(withPrivate: boolean): Promise<Published> {
    const stores = await makeMemoryStores()
    made.stores.push(stores)
    const vault = await copyFixtureVault(stores)
    const known = JSON.parse(await readFile(FIXTURE_NOTE_TYPES, 'utf8')) as {
        noteTypes: { name: string; [key: string]: unknown }[]
        notes: Record<string, string>
    }
    const affixes = { prefix: '', suffix: '', prefixOptional: false, suffixOptional: false }
    known.noteTypes.push({ name: 'board-games', displayName: 'Board games', ...affixes })
    const write = async (path: string, text: string): Promise<void> => {
        await mkdir(dirname(join(vault, path)), { recursive: true })
        await writeFile(join(vault, path), text)
        if (path.startsWith(GAMES) && path.endsWith('.md')) known.notes[path] = 'board-games'
    }
    for (const [path, lines] of Object.entries(ADDED)) {
        const written = lines
            .filter((line) => withPrivate || !line.startsWith('P '))
            .map((line) => line.replace(/^P /u, ''))
        await write(path, `${written.join('\n')}\n`)
    }
    const unreadable = withPrivate ? '- lent_to: Vexleytarn' : 'a: [one'
    await write(UNREADABLE, `---\n${unreadable}\n---\n${UNREADABLE_TEXT}`)
    await write(TABLE, BOARD)
    await write(RECEIPT, '%PDF-1.4 an invented receipt')
    const noteTypes = join(vault, '..', 'note-types-of-the-games.json')
    await writeFile(noteTypes, JSON.stringify(known))
    const contentStore = await makeContentStoreCopy(stores)
    const device = testDevice({
        noteTypes: fileNoteTypes(noteTypes),
        vault,
        contentStore,
        attachmentStorage: stores.attachmentStorage
    })
    const queue = await status(device)
    const planned = await plan(device, { include: [...queue.new, ...FIXTURE_CANVASES, TABLE] })
    await publish(device, planned.id, {
        time: '2031-05-01T00:00:00Z',
        device: 'garden-shed',
        face: 'command-line'
    })
    const cache = join(SITE, '.cache')
    await mkdir(cache, { recursive: true })
    const folder = await mkdtemp(join(cache, 'private-properties-spec-'))
    made.folders.push(folder)
    return { stores, contentStore, folder }
}

/** Builds the site of a content store, with this list in its configuration, or with none. */
async function build(
    { stores, contentStore, folder }: Published,
    privateProperties?: readonly string[]
): Promise<Built> {
    const configuration = join(contentStore, 'configuration.json')
    const before = JSON.parse(await readFile(configuration, 'utf8')) as object
    expect(before).not.toHaveProperty('privateProperties')
    await writeFile(configuration, JSON.stringify({ ...before, privateProperties }))
    const dir = join(folder, privateProperties === undefined ? 'dist' : 'dist-of-the-list')
    // Two stores are built at the same time, so each has a cache of its own.
    const child = startSiteBuild(dir, {
        env: { CONTENT_STORE: contentStore, SITE_CACHE_FOLDER: join(folder, 'cache') },
        stdout: 'ignore',
        stderr: 'inherit'
    })
    const exitCode = await child.exited
    await writeFile(configuration, JSON.stringify(before))
    return { stores, contentStore, dir, exitCode }
}

function ready(site: Built | undefined): Built {
    if (site?.exitCode !== 0) throw new Error('the site was not built')
    return site
}

/** The files of a folder, by their path with `/`. */
async function filesOf(folder: string): Promise<Map<string, Buffer>> {
    const entries = await readdir(folder, { recursive: true, withFileTypes: true })
    const files = await Promise.all(
        entries
            .filter((entry) => entry.isFile())
            .map(async (entry) => {
                const path = join(entry.parentPath, entry.name)
                const name = path.slice(folder.length + 1).replaceAll('\\', '/')
                return [name, await readFile(path)] as const
            })
    )
    return new Map(files.sort(([one], [two]) => (one < two ? -1 : 1)))
}

/**
 * The forms of the bytes of a file: as they are, and unpacked. The data of the
 * graph of this small vault is under the size from which a file gets a Brotli
 * copy (`brotli-copies.ts`). A copy would hold a file that these tests read.
 */
function formsOf(name: string, bytes: Buffer): string[] {
    const forms: Uint8Array[] = [bytes]
    if (name.endsWith('.br')) forms.push(brotliDecompressSync(bytes))
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) forms.push(Bun.gunzipSync(new Uint8Array(bytes)))
    return forms.map((form) => new TextDecoder().decode(form).toLowerCase())
}

/** The files that hold one of these words, in a form of their bytes or in their name. */
function filesWith(files: ReadonlyMap<string, Buffer>, words: readonly string[]): string[] {
    return [...files]
        .filter(([name, bytes]) => {
            const texts = [name.toLowerCase(), ...formsOf(name, bytes)]
            return words.some((word) => texts.some((text) => text.includes(word)))
        })
        .map(([name]) => name)
}

interface Entry {
    readonly path: string
    readonly id: string
    readonly links: { readonly path: string }[]
    readonly attachments: { readonly path: string; readonly hash: string }[]
}

/** The manifest entry of a note. */
async function entryOf(site: Built, path: string): Promise<Entry> {
    const files = await filesOf(join(site.contentStore, 'manifest'))
    const entries = [...files.values()].map((bytes) => JSON.parse(bytes.toString()) as Entry)
    const entry = entries.find((one) => one.path === path)
    if (entry === undefined) throw new Error(`the manifest has no entry for "${path}"`)
    return entry
}

beforeAll(async () => {
    const withPrivate = async (): Promise<void> => {
        const store = await published(true)
        listed = await build(store, ['Row mark'])
        hidden = await build(store)
    }
    const withNone = async (): Promise<void> => {
        bare = await build(await published(false))
    }
    await Promise.all([withPrivate(), withNone()])
}, 600_000)

afterAll(async () => {
    // Remove only the folders that this test made.
    await Promise.all(made.folders.map((folder) => rm(folder, { recursive: true, force: true })))
    await Promise.all(made.stores.map((stores) => stores.remove()))
}, 120_000)

describe('the private properties of the published notes', () => {
    test('are in the content store, with their values and their links: the other tests cannot pass without them', async () => {
        const site = ready(hidden)
        const notes = await filesOf(join(site.contentStore, 'notes'))
        for (const word of [...PRIVATE_PROPERTIES, ...SECRETS]) {
            expect(filesWith(notes, [word]), word).not.toEqual([])
        }
        const beehive = await entryOf(site, BEEHIVE)
        expect(beehive.attachments.map((file) => file.path)).toEqual([RECEIPT])
        const hedgerow = await entryOf(site, HEDGEROW)
        expect(hedgerow.links.map((link) => link.path)).toContain(PERSON)
        const without = await filesOf(join(ready(bare).contentStore, 'notes'))
        expect(filesWith(without, [...PRIVATE_PROPERTIES, ...SECRETS])).toEqual([])
    })

    test('are in no file of the site: no name, no value, no attachment', async () => {
        const site = ready(hidden)
        const files = await filesOf(site.dir)
        const { attachments } = await entryOf(site, BEEHIVE)
        const hashes = attachments.map((file) => file.hash.slice('sha256:'.length))
        expect(hashes).toHaveLength(1)
        const words = [...PRIVATE_PROPERTIES, ...SHOWN_NAMES, ...SECRETS, ...hashes]
        expect(filesWith(files, words)).toEqual([])
        // No other text of the vault has the two words of a shown name.
        expect(filesWith(await filesOf(ready(bare).dir), SHOWN_NAMES)).toEqual([])
        // The same search finds what the site shows, also in a packed file.
        const shown = filesWith(files, ['cleo marsh'])
        const { id } = await entryOf(site, BEEHIVE)
        expect(shown).toContain(`-/note/${id}.html`)
        expect(shown).toContain(`-/md/${id}.md`)
        const cart = await entryOf(site, QUINCE_CART)
        expect(filesWith(files, ['the shelf of the porch'])).toContain(`-/md/${cart.id}.md`)
        const packed = filesWith(files, ['a game about bees'])
        expect(packed.some((name) => name.endsWith('.pf_fragment'))).toBe(true)
    })

    test('change no byte of the site: it is the site of a vault that never had them', async () => {
        const [one, two] = await Promise.all([filesOf(ready(hidden).dir), filesOf(ready(bare).dir)])
        expect([...one.keys()]).toEqual([...two.keys()])
        expect(one.size).toBeGreaterThan(300)
        const different = [...one].filter(([name, bytes]) => two.get(name)?.equals(bytes) !== true)
        expect(different.map(([name]) => name)).toEqual([])
    })

    test('leave the page of a note out when they cannot be taken out of it', async () => {
        const site = ready(hidden)
        const { id } = await entryOf(site, UNREADABLE)
        const files = await filesOf(site.dir)
        expect([...files.keys()].filter((name) => name.includes(id))).toEqual([])
        expect(filesWith(files, ['a game that no page shows'])).toEqual([])
    })
})

describe('a list of private properties that the author made', () => {
    test('hides its own property, and no other one', async () => {
        const site = ready(listed)
        const files = await filesOf(site.dir)
        expect(filesWith(files, ROW_MARK)).toEqual([])
        const { id } = await entryOf(site, BEEHIVE)
        // The site with no list shows the property that this list hides.
        const other = await filesOf(ready(hidden).dir)
        for (const output of [`-/note/${id}.html`, `-/md/${id}.md`]) {
            expect(filesWith(files, ['osmund vexleytarn'])).toContain(output)
            expect(filesWith(files, ['perpetua hollowmere'])).toContain(output)
            expect(filesWith(other, ['brackenfold'])).toContain(output)
        }
    })
})

describe('the public MCP server on the site', () => {
    test('gives a note without its private properties, and with the other ones', async () => {
        const origin = 'https://garden.example'
        const worker = createWorker({ report: () => undefined })
        const { dir } = ready(hidden)
        const fetchAsset = async ({ url }: Request): Promise<Response> => {
            const name = decodeURIComponent(new URL(url).pathname.slice(1))
            if (name === DEPLOYMENT_RECORD_FILE) {
                return Response.json({
                    contentRevision: null,
                    siteRevision: 'e'.repeat(40),
                    builtAt: '2031-05-01T00:00:00Z'
                })
            }
            const file = Bun.file(join(dir, name))
            return (await file.exists()) ? new Response(file) : new Response(null, { status: 404 })
        }
        const fetchSite = (request: Request): Promise<Response> =>
            worker.fetch(request, { ASSETS: { fetch: fetchAsset } })
        const server = createMcpServer({
            site: { fetch: fetchSite },
            limiter: { limit: () => Promise.resolve({ success: true }) },
            cap: { take: () => Promise.resolve('open') },
            report: () => undefined
        })
        const paths = [BEEHIVE, HEDGEROW].map((path) => canonicalPath(path))
        const answer = await server(
            new Request(`${origin}${MCP_PATH}`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'mcp-protocol-version': '2025-11-25',
                    'cf-connecting-ip': '192.0.2.7'
                },
                body: JSON.stringify({
                    jsonrpc: '2.0',
                    id: 1,
                    method: 'tools/call',
                    params: {
                        name: 'execute',
                        arguments: { steps: [{ id: '0', command: 'read_note', params: { paths } }] }
                    }
                })
            })
        )
        const text = await answer.text()
        expect(text).toContain('Cleo Marsh')
        expect(text).toContain('rating: 8')
        const words = new RegExp([...PRIVATE_PROPERTIES, ...SECRETS].join('|'), 'iu')
        expect(text).not.toMatch(words)
        const markdown = await fetchSite(new Request(`${origin}${markdownPath(BEEHIVE)}`))
        expect(await markdown.text()).not.toMatch(words)
    })
})
