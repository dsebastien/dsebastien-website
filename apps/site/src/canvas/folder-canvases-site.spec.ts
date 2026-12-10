import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Element, Root } from 'hast'
import { fromHtml } from 'hast-util-from-html'
import { select, selectAll } from 'hast-util-select'
import { toText } from 'hast-util-to-text'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
    FIXTURE_NOTE_TYPES,
    FOLDER_NOTE_CANVASES,
    copyFixtureVault,
    makeContentStoreCopy,
    makeTestStores,
    type TestStores
} from '@dsebastien-website/testing'
import { canonicalPath, type ResolverMap } from '@dsebastien-website/resolver'
import { fileNoteTypes, nodeDevice } from '../../../plugin/src/publishing/node/device.ts'
import { plan, publish } from '../../../plugin/src/publishing/tool.ts'

// Issue 241: the page of a folder note lists, under its text, the published
// canvases whose file sits directly in its folder, with the switch of the
// view of the list pages (issue 227). The tool publishes the folder note of
// the fixture vault, a note of its folder and the canvases of the folder: one
// in it, one that it unpublishes again, and one in a folder inside it, whose
// own folder note the test writes into its copy of the vault. One more canvas
// of the folder is never selected. The site is built, and the tests read the
// pages of the output. Invented names only.
const SITE = fileURLToPath(new URL('../..', import.meta.url))
const { folderNote: HERB_BED, inFolder: ROWS, inSubfolder: TRAYS } = FOLDER_NOTE_CANVASES
/** A canvas of the folder that is published, then unpublished. */
const SKETCH = FOLDER_NOTE_CANVASES.notSelected
/** A canvas of the folder that the test writes into its copy and never selects. */
const DRAFT = '10 Garden/Herb bed/Herb draft.canvas'
/** A note of the folder that is no folder note. */
const THYME = '10 Garden/Herb bed/Thyme.md'
/** The folder note of the folder inside it, which the test writes into its copy. */
const CUTTINGS = '10 Garden/Herb bed/Cuttings/Cuttings.md'

let stores: TestStores | undefined
let outDir = ''
let exitCode = -1
let map: ResolverMap | undefined

/** The file of the page of a path, from the resolver map of the build. */
function fileOf(path: string): string {
    const file = map?.pages[path]
    if (file === undefined) throw new Error(`no page at ${path}`)
    return file
}

/** The HTML of the page of a note. */
async function htmlOf(vaultPath: string): Promise<string> {
    return readFile(join(outDir, fileOf(canonicalPath(vaultPath))), 'utf8')
}

/** The path of the page of a canvas. */
function canvasPath(vaultPath: string): string {
    return canonicalPath(`${vaultPath}.md`)
}

function textOf(node: Element | Root | undefined): string {
    return node === undefined ? '' : toText(node).replace(/\s+/gu, ' ').trim()
}

/** The canvases that the page of a note lists: the title and the link of each. */
async function listedOn(vaultPath: string): Promise<{ title: string; href: unknown }[]> {
    const section = select('[data-folder-canvases]', fromHtml(await htmlOf(vaultPath)))
    return selectAll('[data-list] a[data-listed-note]', section ?? undefined).map((link) => ({
        title: textOf(link),
        href: link.properties['href']
    }))
}

beforeAll(async () => {
    stores = await makeTestStores()
    const vault = await copyFixtureVault(stores)
    await writeFile(
        join(vault, ...DRAFT.split('/')),
        JSON.stringify({
            nodes: [{ id: 'd', type: 'text', text: 'Sage?', x: 0, y: 0, width: 200, height: 80 }],
            edges: []
        })
    )
    await writeFile(
        join(vault, ...CUTTINGS.split('/')),
        '---\ntags:\n  - type/note\n---\n\n# Cuttings\n\nThe cuttings of the herb bed.\n'
    )
    const contentStore = await makeContentStoreCopy(stores)
    const device = nodeDevice({
        noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
        vault,
        contentStore,
        attachmentStorage: stores.attachmentStorage
    })
    // The canvases by their paths: the queue lists no canvas (issue 164).
    const first = await plan(device, { include: [HERB_BED, THYME, CUTTINGS, ROWS, TRAYS, SKETCH] })
    await publish(device, first.id, {
        time: '2031-05-01T00:00:00Z',
        device: 'garden-shed',
        face: 'command-line'
    })
    const second = await plan(device, { include: [], remove: [SKETCH] })
    await publish(device, second.id, {
        time: '2031-05-02T00:00:00Z',
        device: 'garden-shed',
        face: 'command-line'
    })
    const cache = join(SITE, '.cache')
    await mkdir(cache, { recursive: true })
    outDir = await mkdtemp(join(cache, 'folder-canvases-'))
    const child = Bun.spawn(['bun', 'run', 'build', '--outDir', outDir], {
        cwd: SITE,
        env: { ...process.env, CONTENT_STORE: contentStore },
        stdout: 'ignore',
        stderr: 'inherit'
    })
    exitCode = await child.exited
    if (exitCode !== 0) return
    map = JSON.parse(await readFile(join(outDir, '-', 'resolver-map.json'), 'utf8')) as ResolverMap
}, 600_000)

afterAll(async () => {
    if (outDir !== '') await rm(outDir, { recursive: true, force: true })
    await stores?.remove()
})

describe('the canvases of the folder of a folder note (issue 241)', () => {
    test('the build completes, with a page for each published canvas', () => {
        expect(exitCode).toBe(0)
        expect(fileOf(canvasPath(ROWS))).toMatch(/^-\/canvas\//u)
        expect(fileOf(canvasPath(TRAYS))).toMatch(/^-\/canvas\//u)
        // The unpublished canvas answers 410, the one that is never selected is no address.
        expect(map?.pages[canvasPath(SKETCH)]).toBeUndefined()
        expect(map?.pages[canvasPath(DRAFT)]).toBeUndefined()
    })

    test('the folder note lists the published canvas of its folder, under its text', async () => {
        expect(await listedOn(HERB_BED)).toEqual([{ title: 'Herb rows', href: canvasPath(ROWS) }])
        const html = await htmlOf(HERB_BED)
        const section = select('[data-folder-canvases]', fromHtml(html))
        expect(section?.tagName).toBe('section')
        expect(section?.properties['ariaLabel']).toBe('Canvases')
        expect(textOf(select('h2.section-title', section ?? undefined) ?? undefined)).toBe(
            'Canvases'
        )
        // Under the text of the note, before the backlinks.
        expect(html.indexOf('data-folder-canvases')).toBeGreaterThan(html.indexOf('data-note-body'))
    })

    test('never a canvas that is unpublished or never selected', async () => {
        const html = await htmlOf(HERB_BED)
        for (const mark of ['Herb sketch', 'Herb+sketch', 'Herb draft', 'Herb+draft']) {
            expect(html).not.toContain(mark)
        }
    })

    test('never a canvas of a folder inside it: its own folder note lists it', async () => {
        const html = await htmlOf(HERB_BED)
        expect(html).not.toContain('Cutting trays')
        expect(html).not.toContain('Cutting+trays')
        expect(await listedOn(CUTTINGS)).toEqual([
            { title: 'Cutting trays', href: canvasPath(TRAYS) }
        ])
    })

    test('has the switch of the view of the list pages, and the page runs its part of the shared script', async () => {
        const page = fromHtml(await htmlOf(HERB_BED))
        const section = select('[data-folder-canvases]', page)
        const buttons = selectAll('[data-list-view-switch] button', section ?? undefined)
        expect(buttons.map((button) => [textOf(button), button.properties['ariaPressed']])).toEqual(
            [
                ['Cards', 'true'],
                ['List', 'false']
            ]
        )
        const parts = select('script[data-parts]', page)?.properties['dataParts']
        expect(String(parts).split(' ')).toContain('list-view')
    })

    test('no section, no switch and no part of the list view on a note that is no folder note', async () => {
        const html = await htmlOf(THYME)
        expect(html).not.toContain('data-folder-canvases')
        expect(html).not.toContain('data-list-view-switch')
        const parts = select('script[data-parts]', fromHtml(html))?.properties['dataParts']
        expect(String(parts).split(' ')).not.toContain('list-view')
    })

    // Business rule 18: the raw Markdown of a note is its cleaned note. The
    // list is made by the build, as the backlinks and the related notes are:
    // it is no part of the note.
    test('the raw Markdown of the folder note is its cleaned note, with no list of canvases', async () => {
        const id = /^-\/note\/([0-9a-f]{16})\.html$/u.exec(fileOf(canonicalPath(HERB_BED)))?.[1]
        const markdown = await readFile(join(outDir, '-', 'md', `${id ?? ''}.md`), 'utf8')
        expect(markdown).toContain('The folder note of the herb bed.')
        expect(markdown).not.toContain('Herb rows')
        expect(markdown).not.toContain('Herb+rows')
    })
})
