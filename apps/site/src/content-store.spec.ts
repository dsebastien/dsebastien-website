import { afterEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { attachmentPath } from '@dsebastien-website/resolver'
import { rejectionOf } from '@dsebastien-website/testing'
import { PrivatePropertiesError } from './note-properties.ts'
import * as contentStoreModule from './content-store.ts'
import {
    readClassLists,
    readCleanedNote,
    readHomeTopics,
    readStartHere,
    readImportRun,
    readNoindexFolders,
    readPrivateProperties,
    readPublication,
    readPublicNote,
    readPublishedNotes,
    readRedirectList
} from './content-store.ts'

// How the build reads the content store. A content store that cannot be
// trusted stops the build: a site with a part of the notes must never go out
// as if it were the whole site.
const SITE = fileURLToPath(new URL('..', import.meta.url))

const ENTRY = {
    aliases: [],
    attachments: [],
    cleanedHash: 'sha256:0',
    cleaningVersion: 2,
    firstPublished: '2031-04-01T08:00:00Z',
    formerPaths: [],
    lastPublished: '2031-04-01T08:00:00Z',
    links: [],
    sourceHash: 'sha256:0',
    state: 'published'
}

let folder: string | undefined

/** Makes a content store with these manifest files and names it in the variable that the build reads. */
async function contentStore(manifest: Record<string, unknown>): Promise<void> {
    const cache = join(SITE, '.cache')
    await mkdir(cache, { recursive: true })
    folder = await mkdtemp(join(cache, 'content-store-spec-'))
    await mkdir(join(folder, 'manifest'))
    for (const [name, entry] of Object.entries(manifest)) {
        await Bun.write(join(folder, 'manifest', name), JSON.stringify(entry))
    }
    process.env['CONTENT_STORE'] = folder
}

afterEach(async () => {
    delete process.env['CONTENT_STORE']
    // Remove only a folder that this test made.
    if (folder !== undefined) {
        await rm(folder, { recursive: true, force: true })
        folder = undefined
    }
})

describe('published notes of a content store', () => {
    test('are the entries of the manifest, with the canonical path and the page file of each', async () => {
        await contentStore({
            'b.json': {
                ...ENTRY,
                id: 'bbbbbbbbbbbbbbbb',
                path: 'Welcome.md',
                links: [{ link: 'Compost basics', path: '10 Garden/Compost basics.md' }],
                attachments: [
                    {
                        hash: 'sha256:a9526809f9da4f3a083bceb07247ac2633b41de1ddf9cad8d37e0a518b550a33',
                        height: 12,
                        link: 'garden-plan.png',
                        path: 'Attachments/garden-plan.png',
                        size: 78,
                        width: 16
                    },
                    {
                        hash: 'sha256:a9526809f9da4f3a083bceb07247ac2633b41de1ddf9cad8d37e0a518b550a33',
                        link: 'map.pdf',
                        path: 'Maps/map.pdf',
                        size: 9
                    }
                ]
            },
            'a.json': {
                ...ENTRY,
                id: 'aaaaaaaaaaaaaaaa',
                path: '10 Garden/Compost basics.md',
                aliases: ['Composting'],
                formerPaths: [
                    'Shed/Compost.md',
                    { path: 'Compost basics.md', time: '2031-03-10T09:00:00Z' }
                ],
                firstPublished: '2031-03-01T07:30:00Z',
                lastPublished: '2031-03-20T18:05:00Z'
            }
        })

        expect(await readPublishedNotes()).toEqual([
            {
                id: 'aaaaaaaaaaaaaaaa',
                vaultPath: '10 Garden/Compost basics.md',
                path: '/10+Garden/Compost+basics',
                file: '-/note/aaaaaaaaaaaaaaaa.html',
                markdownFile: '-/md/aaaaaaaaaaaaaaaa.md',
                aliases: ['Composting'],
                // A former path written before R82 has no time.
                formerPaths: [
                    'Shed/Compost.md',
                    { path: 'Compost basics.md', time: '2031-03-10T09:00:00Z' }
                ],
                title: 'Compost basics',
                firstPublished: '2031-03-01T07:30:00Z',
                lastPublished: '2031-03-20T18:05:00Z',
                links: [],
                attachments: []
            },
            {
                id: 'bbbbbbbbbbbbbbbb',
                vaultPath: 'Welcome.md',
                path: '/Welcome',
                file: '-/note/bbbbbbbbbbbbbbbb.html',
                markdownFile: '-/md/bbbbbbbbbbbbbbbb.md',
                aliases: [],
                formerPaths: [],
                title: 'Welcome',
                firstPublished: '2031-04-01T08:00:00Z',
                lastPublished: '2031-04-01T08:00:00Z',
                links: [{ link: 'Compost basics', path: '10 Garden/Compost basics.md' }],
                attachments: [
                    {
                        link: 'garden-plan.png',
                        key: 'a9526809f9da4f3a083bceb07247ac2633b41de1ddf9cad8d37e0a518b550a33',
                        url: '/-/attachments/a9526809f9da4f3a083bceb07247ac2633b41de1ddf9cad8d37e0a518b550a33/garden-plan.png',
                        name: 'garden-plan.png',
                        width: 16,
                        height: 12
                    },
                    {
                        link: 'map.pdf',
                        key: 'a9526809f9da4f3a083bceb07247ac2633b41de1ddf9cad8d37e0a518b550a33',
                        url: '/-/attachments/a9526809f9da4f3a083bceb07247ac2633b41de1ddf9cad8d37e0a518b550a33/map.pdf',
                        name: 'map.pdf'
                    }
                ]
            }
        ])
    })

    test('read an entry whose update is held (updateHeld) as any other entry, published or not (issue 106)', async () => {
        await contentStore({
            'a.json': { ...ENTRY, id: 'aaaaaaaaaaaaaaaa', path: 'Held.md', updateHeld: true },
            'b.json': {
                ...ENTRY,
                id: 'bbbbbbbbbbbbbbbb',
                path: 'Gone.md',
                state: 'unpublished',
                updateHeld: true
            }
        })

        const notes = await readPublishedNotes()

        expect(notes.map((note) => [note.vaultPath, note.id])).toEqual([
            ['Held.md', 'aaaaaaaaaaaaaaaa']
        ])
        expect(Object.keys(notes[0] ?? {})).not.toContain('updateHeld')
        expect((await readPublication()).removed.map((note) => note.vaultPath)).toEqual(['Gone.md'])
    })

    // Issue 160: a canvas is no attachment, also when an entry that an older
    // version of the tool wrote, or a held update, still lists one. The
    // deployment reads the same list, so it never uploads the canvas.
    test('read no canvas as an attachment, in any letter case (issue 160)', async () => {
        const item = (path: string, digit: string): Record<string, unknown> => ({
            hash: `sha256:${digit.repeat(64)}`,
            link: path.slice(path.lastIndexOf('/') + 1),
            path,
            size: 1
        })
        await contentStore({
            'a.json': {
                ...ENTRY,
                id: 'aaaaaaaaaaaaaaaa',
                path: 'Board.md',
                attachments: [
                    item('Kitchen/board.canvas', 'a'),
                    item('Kitchen/Wall.CANVAS', 'b'),
                    item('Kitchen/board.canvas.png', 'c'),
                    item('Kitchen/plan.Canvas', 'd')
                ]
            }
        })

        const [note] = await readPublishedNotes()

        expect(note?.attachments.map((file) => [file.link, file.key])).toEqual([
            ['board.canvas.png', 'c'.repeat(64)]
        ])
    })

    // Issue 165: the entry of a canvas gives the page of the canvas and its
    // gone address, apart from the notes: no note, no import run. The build
    // reads the keys that the page uses; a key that a later tool adds stops
    // no build (forward only).
    test('read the entry of a canvas apart from the notes (issue 165)', async () => {
        await contentStore({
            'a.json': { ...ENTRY, id: 'aaaaaaaaaaaaaaaa', path: 'Welcome.md' },
            'b.json': {
                ...ENTRY,
                aliases: undefined,
                id: 'bbbbbbbbbbbbbbbb',
                path: '10 Garden/Bed layout.canvas',
                firstPublished: '2030-01-01T08:00:00Z',
                attachments: [
                    {
                        hash: `sha256:${'b'.repeat(64)}`,
                        link: 'Attachments/plot.png',
                        path: 'Attachments/plot.png',
                        size: 4
                    }
                ],
                somethingNew: true
            },
            'c.json': {
                id: 'cccccccccccccccc',
                path: 'Old boards/Shed.canvas',
                state: 'unpublished',
                formerPaths: ['Shed.canvas'],
                somethingNew: true
            }
        })

        const { notes, removed, canvases, removedCanvases, importRun } = await readPublication()

        expect(notes.map((note) => note.vaultPath)).toEqual(['Welcome.md'])
        expect(removed).toEqual([])
        expect(canvases).toEqual([
            {
                id: 'bbbbbbbbbbbbbbbb',
                vaultPath: '10 Garden/Bed layout.canvas',
                resolverPath: '10 Garden/Bed layout.canvas.md',
                path: '/10+Garden/Bed+layout.canvas',
                file: '-/canvas/bbbbbbbbbbbbbbbb.html',
                markdownFile: '-/md/bbbbbbbbbbbbbbbb.md',
                formerPaths: [],
                title: 'Bed layout',
                firstPublished: '2030-01-01T08:00:00Z',
                lastPublished: '2031-04-01T08:00:00Z',
                links: [],
                attachments: [
                    {
                        link: 'Attachments/plot.png',
                        key: 'b'.repeat(64),
                        url: attachmentPath(`sha256:${'b'.repeat(64)}`, 'Attachments/plot.png'),
                        name: 'plot.png'
                    }
                ]
            }
        ])
        expect(removedCanvases).toEqual([
            { resolverPath: 'Old boards/Shed.canvas.md', formerPaths: ['Shed.canvas.md'] }
        ])
        expect(importRun).toBe('2031-04-01T08:00:00Z')
    })

    // Issue 165, review: a note `X.canvas.md` keeps the address of the canvas `X.canvas` (D21).
    test('gives no page to a canvas whose address a published note has', async () => {
        await contentStore({
            'a.json': { ...ENTRY, id: 'aaaaaaaaaaaaaaaa', path: 'A/Plan.canvas.md' },
            'b.json': {
                ...ENTRY,
                aliases: undefined,
                id: 'bbbbbbbbbbbbbbbb',
                path: 'A/Plan.canvas'
            }
        })

        const { notes, canvases } = await readPublication()

        expect(notes.map((note) => note.vaultPath)).toEqual(['A/Plan.canvas.md'])
        expect(canvases).toEqual([])
    })

    test.each([
        ['no state', { path: 'Welcome.canvas' }],
        ['no identity', { ...ENTRY, path: 'Welcome.canvas', id: 'x' }],
        [
            'a former path of a note',
            { ...ENTRY, id: 'bbbbbbbbbbbbbbbb', path: 'A.canvas', formerPaths: ['B.md'] }
        ]
    ])('stop at the entry of a canvas with %s', async (_name, entry) => {
        await contentStore({ 'b.json': entry })

        expect(readPublication()).rejects.toThrow('manifest/b.json is not a manifest entry')
    })

    test('read an entry with the fingerprints of its published texts as any other entry (issue 74)', async () => {
        const fingerprints = {
            hashes: [`sha256:${'a'.repeat(64)}`],
            ignoredProperties: ['created', 'updated']
        }
        await contentStore({
            'a.json': { ...ENTRY, id: 'aaaaaaaaaaaaaaaa', path: 'Kept.md', fingerprints }
        })

        const notes = await readPublishedNotes()

        expect(notes.map((note) => [note.vaultPath, note.id])).toEqual([
            ['Kept.md', 'aaaaaaaaaaaaaaaa']
        ])
        expect(Object.keys(notes[0] ?? {})).not.toContain('fingerprints')
    })

    test('read the post that the tool verified as the original of a note (issue 55)', async () => {
        const original = {
            checked: '2031-04-01T08:00:00Z',
            url: 'https://www.dsebastien.net/a-post/'
        }
        await contentStore({
            'a.json': { ...ENTRY, id: 'aaaaaaaaaaaaaaaa', path: 'Article.md', original },
            'b.json': { ...ENTRY, id: 'bbbbbbbbbbbbbbbb', path: 'Other.md' }
        })

        const notes = await readPublishedNotes()

        expect(notes.map((note) => note.original)).toEqual([original.url, undefined])
    })

    // The canonical link of the page names the original: it must be a post
    // of the main site, as the tool records it.
    const wrongOriginals: [string, unknown][] = [
        ['an original that is a text', 'https://www.dsebastien.net/a-post/'],
        ['an original without a time', { url: 'https://www.dsebastien.net/a-post/' }],
        [
            'an original on another host',
            { checked: ENTRY.firstPublished, url: 'https://example.net/a/' }
        ],
        [
            'an original not in its comparison form',
            { checked: ENTRY.firstPublished, url: 'https://www.dsebastien.net/A-Post' }
        ]
    ]
    test.each(wrongOriginals)('stop the build when an entry has %s', async (_name, original) => {
        await contentStore({
            'a.json': { ...ENTRY, id: 'aaaaaaaaaaaaaaaa', path: 'Article.md', original }
        })

        expect(await rejectionOf(readPublishedNotes())).toContain('manifest entry')
    })

    test('are none when the build has no content store', async () => {
        expect(await readPublishedNotes()).toEqual([])
    })

    test('stop the build when the content store is not a folder', async () => {
        process.env['CONTENT_STORE'] = join(SITE, '.cache', 'no-such-content-store')

        expect(await rejectionOf(readPublishedNotes())).toContain('not a folder')
    })

    test('stop the build when two entries have the same path', async () => {
        await contentStore({
            'a.json': { ...ENTRY, id: 'aaaaaaaaaaaaaaaa', path: 'Welcome.md' },
            'b.json': { ...ENTRY, id: 'bbbbbbbbbbbbbbbb', path: 'Welcome.md' }
        })

        expect(await rejectionOf(readPublishedNotes())).toContain('Welcome.md')
    })

    test('stop the build when an entry is not a manifest entry', async () => {
        await contentStore({ 'a.json': ['not', 'an', 'entry'] })

        expect(await rejectionOf(readPublishedNotes())).toContain('manifest entry')
    })

    // The id becomes the name of a file of the site.
    test('stop the build when an id is not 16 hexadecimal digits', async () => {
        await contentStore({ 'a.json': { ...ENTRY, id: '../../outside', path: 'Welcome.md' } })

        expect(await rejectionOf(readPublishedNotes())).toContain('manifest entry')
    })

    // A former path becomes an address of the site (URL-21, R66).
    for (const former of [
        ['../Outside.md'],
        ['Old'],
        ['a//b.md'],
        [3],
        'Old.md',
        [{ path: 'Old.md' }],
        [{ path: 'Old', time: '2031-03-10T09:00:00Z' }],
        [{ path: 'Old.md', time: 'yesterday' }],
        [{ path: 'Old.md', time: '2031-03-10T09:00:00Z', by: 'x' }]
    ]) {
        test(`stop the build when the former paths are ${JSON.stringify(former)}`, async () => {
            await contentStore({
                'a.json': {
                    ...ENTRY,
                    id: 'aaaaaaaaaaaaaaaa',
                    path: 'Welcome.md',
                    formerPaths: former
                }
            })

            expect(await rejectionOf(readPublishedNotes())).toContain('manifest entry')
        })
    }

    // The page of a note shows a date of publication when the note has no date
    // property (PAGE-05).
    const wrongDates: [string, Record<string, unknown>][] = [
        ['no first publication', { firstPublished: undefined }],
        ['a last publication that is not a time', { lastPublished: 'yesterday' }]
    ]
    for (const [name, change] of wrongDates) {
        test(`stop the build when an entry has ${name}`, async () => {
            await contentStore({
                'a.json': { ...ENTRY, id: 'aaaaaaaaaaaaaaaa', path: 'Welcome.md', ...change }
            })

            expect(await rejectionOf(readPublishedNotes())).toContain('manifest entry')
        })
    }

    // The page of a note reads its links from the entry.
    const wrongLinks: [string, unknown][] = [
        ['no links', undefined],
        ['links that are not a list', 'Welcome'],
        ['a link without the path of its target', [{ link: 'Welcome' }]]
    ]
    test.each(wrongLinks)('stop the build when an entry has %s', async (_name, links) => {
        await contentStore({
            'a.json': { ...ENTRY, id: 'aaaaaaaaaaaaaaaa', path: 'Welcome.md', links }
        })

        expect(await rejectionOf(readPublishedNotes())).toContain('manifest entry')
    })
})

// The import (decision R62): the run of the first publication of the content
// store, read from every entry, so that an unpublished note still counts.
describe('the import run of a content store', () => {
    test('is the earliest first publication of any entry, also of an unpublished one', async () => {
        await contentStore({
            'a.json': { ...ENTRY, id: 'aaaaaaaaaaaaaaaa', path: 'A.md', state: 'unpublished' },
            'b.json': {
                ...ENTRY,
                id: 'bbbbbbbbbbbbbbbb',
                path: 'B.md',
                firstPublished: '2031-05-01T00:00:00Z',
                lastPublished: '2031-05-01T00:00:00Z'
            }
        })
        expect(await readImportRun()).toBe('2031-04-01T08:00:00Z')
    })

    test('is none without a content store or without a publication', async () => {
        expect(await readImportRun()).toBeUndefined()
        await contentStore({})
        expect(await readImportRun()).toBeUndefined()
    })
})

// The notes that the author unpublished keep their entries: their addresses
// answer 410 (URL-27, decision R64). The build reads their paths only, never
// their cleaned notes: an alias that an older entry still lists answers 404,
// as after a takedown (issue 224).
describe('unpublished notes of a content store', () => {
    test('are the entries in the state unpublished, by path, with no alias', async () => {
        await contentStore({
            'a.json': {
                ...ENTRY,
                id: 'aaaaaaaaaaaaaaaa',
                path: 'Z/Old.md',
                aliases: ['Gone'],
                formerPaths: ['Y/Older name.md'],
                state: 'unpublished'
            },
            'b.json': { ...ENTRY, id: 'bbbbbbbbbbbbbbbb', path: 'Live.md' },
            'c.json': { ...ENTRY, id: 'cccccccccccccccc', path: 'A/Older.md', state: 'unpublished' }
        })
        expect((await readPublication()).removed).toEqual([
            { vaultPath: 'A/Older.md', aliases: [], formerPaths: [] },
            { vaultPath: 'Z/Old.md', aliases: [], formerPaths: ['Y/Older name.md'] }
        ])
        expect((await readPublishedNotes()).map((note) => note.vaultPath)).toEqual(['Live.md'])
    })

    test('are none without a content store', async () => {
        expect((await readPublication()).removed).toEqual([])
    })

    test('stop the build when an unpublished entry has the path of another entry', async () => {
        await contentStore({
            'a.json': { ...ENTRY, id: 'aaaaaaaaaaaaaaaa', path: 'Same.md', state: 'unpublished' },
            'b.json': { ...ENTRY, id: 'bbbbbbbbbbbbbbbb', path: 'Same.md' }
        })
        expect(await rejectionOf(readPublication())).toContain('"Same.md"')
    })

    test('stop the build when an entry has a state that is neither published nor unpublished', async () => {
        await contentStore({
            'a.json': { ...ENTRY, id: 'aaaaaaaaaaaaaaaa', path: 'Odd.md', state: 'hidden' }
        })
        expect(await rejectionOf(readPublication())).toContain('manifest/a.json')
    })
})

// The redirect list (issue 44): a private file of the content store that only
// the build reads. A list that cannot be read stops the build, with the name
// of the file and no old path of it.
// The one read of a cleaned note for an output (issue 6, R217): no caller can
// get the private properties, whose rules are in `private-properties.ts`.
describe('the cleaned note of a published note', () => {
    const KEYS = ['lent_to', 'pledged_via']

    /** Writes a cleaned note into the content store of the test. */
    async function cleanedNote(text: string): Promise<void> {
        await contentStore({})
        await Bun.write(join(folder ?? '', 'notes', 'Games', 'Beehive.md'), text)
    }

    test('is its public text, without the private properties', async () => {
        await cleanedNote('---\nrating: 8\nlent_to: "[[Ada Quill]]"\n---\n\n# Beehive\n')
        const text = '---\nrating: 8\n---\n\n# Beehive\n'
        expect(await readCleanedNote('Games/Beehive.md', KEYS)).toBe(text)
        expect(await readPublicNote('Games/Beehive.md', KEYS)).toEqual({ text, hadPrivate: true })
    })

    test('is the text of the content store when the list is empty', async () => {
        const text = '---\nrating: 8\nlent_to: "[[Ada Quill]]"\n---\n\n# Beehive\n'
        await cleanedNote(text)
        expect(await readPublicNote('Games/Beehive.md', [])).toEqual({ text, hadPrivate: false })
    })

    test('is the text of the content store when it names no private property', async () => {
        const text = '---\nrating: 8\n---\n\nThe word lent_to.\n'
        await cleanedNote(text)
        expect(await readCleanedNote('Games/Beehive.md', KEYS)).toBe(text)
        expect(await readPublicNote('Games/Beehive.md', KEYS)).toEqual({ text, hadPrivate: false })
    })

    test('has no other reader: a new one must give the public text too', () => {
        const readers = Object.keys(contentStoreModule).filter((name) => /note$/iu.test(name))
        expect(readers.sort()).toEqual(['readCleanedNote', 'readPublicNote'])
    })

    test('is refused when its private property cannot be taken out, and a missing file is another error', async () => {
        await cleanedNote('---\n- lent_to: Ada\n---\n')
        const errorOf = (path: string): Promise<unknown> =>
            readCleanedNote(path, KEYS).catch((error: unknown) => error)
        expect(await errorOf('Games/Beehive.md')).toBeInstanceOf(PrivatePropertiesError)
        const missing = await errorOf('Games/None.md')
        expect(missing).toBeInstanceOf(Error)
        expect(missing).not.toBeInstanceOf(PrivatePropertiesError)
    })
})

describe('the redirect list of a content store', () => {
    test('is the list of redirects.json', async () => {
        await contentStore({})
        await Bun.write(
            join(folder ?? '', 'redirects.json'),
            JSON.stringify({ version: 1, gone: ['Old/Stats'] })
        )
        expect(await readRedirectList()).toEqual({
            redirects: [],
            gone: ['Old/Stats'],
            prefixes: []
        })
    })

    test('is empty without the file, and without a content store', async () => {
        expect(await readRedirectList()).toEqual({ redirects: [], gone: [], prefixes: [] })
        await contentStore({})
        expect(await readRedirectList()).toEqual({ redirects: [], gone: [], prefixes: [] })
    })

    test('stops the build when the file is not JSON or not a redirect list', async () => {
        await contentStore({})
        await Bun.write(join(folder ?? '', 'redirects.json'), '{ not json')
        expect(await rejectionOf(readRedirectList())).toContain('redirects.json')
        await Bun.write(join(folder ?? '', 'redirects.json'), JSON.stringify({ version: 2 }))
        expect(await rejectionOf(readRedirectList())).toContain('redirects.json')
    })
})

// The noindex folders (R103): the optional list of configuration.json of the
// content store, which the build applies. A wrong list stops the build, as it
// stops the publishing tool.
describe('the noindex folders of a content store', () => {
    test('are the list noindexFolders of configuration.json', async () => {
        await contentStore({})
        await Bun.write(
            join(folder ?? '', 'configuration.json'),
            JSON.stringify({
                denyList: ['Locked Shed'],
                noindexFolders: ['Seed Bank', 'Pond/Frogs']
            })
        )
        expect(await readNoindexFolders()).toEqual(['Seed Bank', 'Pond/Frogs'])
    })

    test('are empty without the list, without the file, and without a content store', async () => {
        expect(await readNoindexFolders()).toEqual([])
        await contentStore({})
        expect(await readNoindexFolders()).toEqual([])
        await Bun.write(join(folder ?? '', 'configuration.json'), JSON.stringify({ denyList: [] }))
        expect(await readNoindexFolders()).toEqual([])
    })

    test('stop the build when the list is wrong', async () => {
        await contentStore({})
        await Bun.write(
            join(folder ?? '', 'configuration.json'),
            JSON.stringify({ denyList: [], noindexFolders: ['Seed Bank/'] })
        )
        // The kind of the fault only: a build log can be public (issue 162).
        expect(await rejectionOf(readNoindexFolders())).toBe(
            'configuration.json: an entry of the noindex folders is not a vault path'
        )
        await Bun.write(join(folder ?? '', 'configuration.json'), '{ not json')
        expect(await rejectionOf(readNoindexFolders())).toContain('configuration.json')
    })

    test('stop the build on a wrong list of ignored paths or a near key, with no path in the message', async () => {
        await contentStore({})
        const secret = 'Private diary/Shed secret.canvas'
        const wrong: [unknown, string][] = [
            [
                { denyList: [], ignoredPaths: [`./${secret}`] },
                'configuration.json: an entry of the ignored paths is not a vault path'
            ],
            [
                { denyList: [], ignoredPaths: [`${secret} `] },
                'configuration.json: an entry of the ignored paths is not a canvas: its name does not end in .canvas. A note is guarded by its publish_ignore property'
            ],
            [
                { denyList: [], ignoredPaths: [secret, secret] },
                'configuration.json: the ignored paths name an entry two times'
            ],
            [
                { denyList: [], ignored_paths: [secret] },
                'configuration.json: a key is not a key of this version of the tool'
            ],
            [
                { 'denyList': [], 'Private diary': [] },
                'configuration.json: a key is not a key of this version of the tool'
            ],
            [
                { denyList: [`../${secret}`] },
                'configuration.json: an entry of the deny list is not a vault path'
            ]
        ]
        for (const [value, kind] of wrong) {
            await Bun.write(join(folder ?? '', 'configuration.json'), JSON.stringify(value))
            const message = await rejectionOf(readNoindexFolders())
            expect(message).toBe(kind)
            expect(message).not.toContain('Shed secret')
            expect(message).not.toContain('Private diary')
            expect(message).not.toContain('ignored_paths')
        }
    })
})

// The "start here" notes (R212, issue 297): the list of home.json, with the
// vault paths of notes. A wrong file stops the build, and its message names no
// note.
describe('the "start here" notes of a content store', () => {
    test('are the list startHere of home.json, in its order, and empty without it', async () => {
        expect(await readStartHere()).toEqual([])
        await contentStore({})
        expect(await readStartHere()).toEqual([])
        const startHere = ['10 Garden/Pond.md', 'Compost.md']
        await Bun.write(join(folder ?? '', 'home.json'), JSON.stringify({ startHere }))
        expect(await readStartHere()).toEqual(startHere)
    })

    test('stop the build when the file is wrong, with no note in the message', async () => {
        await contentStore({})
        const wrong: [string, string][] = [
            ['Shed secret', 'home.json is not JSON'],
            ['{"start": ["Shed secret.md"]}', 'home.json: "startHere" must be a list of notes'],
            ['{"startHere": "Shed secret.md"}', 'home.json: "startHere" must be a list of notes'],
            ['{"startHere": ["Shed.md", 3]}', 'home.json: "startHere" must be a list of notes'],
            [
                '{"startHere": ["Shed secret"]}',
                'home.json: an entry of "startHere" is not the vault path of a note'
            ],
            [
                '{"startHere": ["Shed.md", "Shed.md"]}',
                'home.json: "startHere" names a note two times'
            ]
        ]
        for (const [text, message] of wrong) {
            await Bun.write(join(folder ?? '', 'home.json'), text)
            expect(await rejectionOf(readStartHere())).toBe(message)
        }
    })
})

// The home topics (R153): the optional list of configuration.json of the
// content store, which the home page shows in its order. A wrong list stops
// the build, as it stops the publishing tool.
describe('the home topics of a content store', () => {
    test('are the list homeTopics of configuration.json, in its order', async () => {
        await contentStore({})
        await Bun.write(
            join(folder ?? '', 'configuration.json'),
            JSON.stringify({ denyList: [], homeTopics: ['pond', 'Garden/Compost', 'reading'] })
        )
        expect(await readHomeTopics()).toEqual(['pond', 'Garden/Compost', 'reading'])
    })

    test('are empty without the list, without the file, and without a content store', async () => {
        expect(await readHomeTopics()).toEqual([])
        await contentStore({})
        expect(await readHomeTopics()).toEqual([])
        await Bun.write(join(folder ?? '', 'configuration.json'), JSON.stringify({ denyList: [] }))
        expect(await readHomeTopics()).toEqual([])
    })

    test('stop the build when the list is wrong, with no tag in the message', async () => {
        await contentStore({})
        const wrong: [unknown, string][] = [
            [
                { denyList: [], homeTopics: ['#shed-secret'] },
                'configuration.json: an entry of the home topics is not a tag'
            ],
            [
                { denyList: [], homeTopics: ['shed-secret', 'Shed-Secret'] },
                'configuration.json: the home topics name an entry two times'
            ],
            [
                { denyList: [], homeTopics: 'shed-secret' },
                'configuration.json: the home topics must be a list of tags'
            ]
        ]
        for (const [value, kind] of wrong) {
            await Bun.write(join(folder ?? '', 'configuration.json'), JSON.stringify(value))
            const message = await rejectionOf(readHomeTopics())
            expect(message).toBe(kind)
            expect(message.toLowerCase()).not.toContain('shed-secret')
        }
    })
})

// The lists of the content classes (R179, R182): the optional lists of
// configuration.json, with the rules of the other lists.
describe('the lists of the content classes of a content store', () => {
    test('are the lists thirdPartyNoteTypes and allRightsReservedNoteTypes of configuration.json, in their order', async () => {
        await contentStore({})
        await Bun.write(
            join(folder ?? '', 'configuration.json'),
            JSON.stringify({
                denyList: [],
                thirdPartyNoteTypes: ['verses', 'quotes'],
                allRightsReservedNoteTypes: ['manuals', 'verses']
            })
        )
        expect(await readClassLists()).toEqual({
            thirdParty: ['verses', 'quotes'],
            allRightsReserved: ['manuals', 'verses']
        })
    })

    test('are empty without the lists, without the file, and without a content store', async () => {
        const none = { thirdParty: [], allRightsReserved: [] }
        expect(await readClassLists()).toEqual(none)
        await contentStore({})
        expect(await readClassLists()).toEqual(none)
        await Bun.write(join(folder ?? '', 'configuration.json'), JSON.stringify({ denyList: [] }))
        expect(await readClassLists()).toEqual(none)
    })

    test('stop the build when a list is wrong, with no name in the message', async () => {
        await contentStore({})
        const wrong: [unknown, string][] = [
            [
                { denyList: [], thirdPartyNoteTypes: ['Shed-Secret'] },
                'configuration.json: an entry of the third-party note types is not a note type name'
            ],
            [
                { denyList: [], thirdPartyNoteTypes: ['shed-secret', 'shed-secret'] },
                'configuration.json: the third-party note types name an entry two times'
            ],
            [
                { denyList: [], thirdPartyNoteTypes: 'shed-secret' },
                'configuration.json: the third-party note types must be a list of note type names'
            ],
            [
                { denyList: [], allRightsReservedNoteTypes: ['Shed-Secret'] },
                'configuration.json: an entry of the all-rights-reserved note types is not a note type name'
            ],
            [
                { denyList: [], allRightsReservedNoteTypes: ['shed-secret', 'shed-secret'] },
                'configuration.json: the all-rights-reserved note types name an entry two times'
            ]
        ]
        for (const [value, kind] of wrong) {
            await Bun.write(join(folder ?? '', 'configuration.json'), JSON.stringify(value))
            const message = await rejectionOf(readClassLists())
            expect(message).toBe(kind)
            expect(message.toLowerCase()).not.toContain('shed-secret')
        }
    })
})

// The private properties (issue 6, R218): the optional list of
// configuration.json. A list that is not there is never an empty list.
describe('the private properties of a content store', () => {
    /** The list, with this value as the configuration of the content store. */
    async function listOf(value: unknown): Promise<readonly string[]> {
        await Bun.write(join(folder ?? '', 'configuration.json'), JSON.stringify(value))
        return await readPrivateProperties()
    }

    test('are the list privateProperties of configuration.json, in its order', async () => {
        await contentStore({})
        const privateProperties = ['Shelf mark', 'lent_to', 'price']
        expect(await listOf({ denyList: [], privateProperties })).toEqual(privateProperties)
    })

    test('are none when the author made the list empty', async () => {
        await contentStore({})
        expect(await listOf({ denyList: [], privateProperties: [] })).toEqual([])
    })

    test('are the two of the start without the list, without the file, and without a content store', async () => {
        const start = ['lent_to', 'pledged_via']
        expect(await readPrivateProperties()).toEqual(start)
        await contentStore({})
        expect(await readPrivateProperties()).toEqual(start)
        expect(await listOf({ denyList: [] })).toEqual(start)
    })

    test('stop the build when the list is wrong, with no name in the message', async () => {
        await contentStore({})
        const wrong: [unknown, string][] = [
            [['shed-secret:'], 'an entry of the private properties is not a property name'],
            [['shed-secret', 'Shed-Secret'], 'the private properties name an entry two times'],
            [['Tags'], 'an entry of the private properties is a property that the site needs'],
            ['shed-secret', 'the private properties must be a list of property names'],
            [null, 'the private properties must be a list of property names']
        ]
        for (const [privateProperties, kind] of wrong) {
            const message = await rejectionOf(listOf({ denyList: [], privateProperties }))
            expect(message).toBe(`configuration.json: ${kind}`)
        }
        await Bun.write(join(folder ?? '', 'configuration.json'), '{ "privateProperties": [')
        expect(await rejectionOf(readPrivateProperties())).toContain('configuration.json')
    })
})
