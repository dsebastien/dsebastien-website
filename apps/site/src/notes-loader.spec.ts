import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { rejectionOf } from '@dsebastien-website/testing'
import type { LoaderContext } from 'astro/loaders'
import { notesLoader, tolerantEntryTypes } from './notes-loader.ts'

// The content collection of the notes (issue 224): a cleaned note whose
// properties cannot be read never stops the whole build. Its entry has no
// data, and the build leaves its page out (`note-properties.ts`).

interface EntryInfo {
    readonly data: Record<string, unknown>
    readonly body: string
    readonly slug: string
    readonly rawData: string
}

function entryType(fails: boolean) {
    return {
        extensions: ['.md'],
        getEntryInfo: ({ contents }: { contents: string; fileUrl: URL }): Promise<EntryInfo> =>
            fails
                ? Promise.reject(new Error('Map keys must be unique'))
                : Promise.resolve({ data: { title: 'A' }, body: contents, slug: '', rawData: '' })
    }
}

const KEYS = ['lent_to', 'pledged_via']

describe('the entry types of the notes', () => {
    test('a note whose properties cannot be read gets no data, and the build goes on', async () => {
        const types = tolerantEntryTypes(new Map([['.md', entryType(true)]]), KEYS)
        const info = await types.get('.md')?.getEntryInfo({
            contents: '---\na: 1\na: 2\n---\nText\n',
            fileUrl: new URL('file:///notes/Twice.md')
        })
        expect(info).toEqual({ data: {}, body: '', slug: '', rawData: '' })
    })

    test('the warning names no note in a build at Cloudflare', async () => {
        const warn = spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            for (const environment of [{}, { WORKERS_CI: '1' }]) {
                const types = tolerantEntryTypes(
                    new Map([['.md', entryType(true)]]),
                    KEYS,
                    environment
                )
                await types.get('.md')?.getEntryInfo({
                    contents: '',
                    fileUrl: new URL('file:///notes/Twice.md')
                })
            }
            const [machine, cloud] = warn.mock.calls.map((call) => String(call[0]))
            expect(machine).toContain('Twice.md cannot be read')
            expect(cloud).toStartWith('[broken-notes] the properties of a note cannot be read')
            expect(cloud).not.toMatch(/Twice|Map keys/u)
        } finally {
            warn.mockRestore()
        }
    })

    // The entry of a note holds its public text alone (issue 6, R217).
    test('get the public text of a note, without its private properties', async () => {
        const types = tolerantEntryTypes(new Map([['.md', entryType(false)]]), KEYS)
        const info = await types.get('.md')?.getEntryInfo({
            contents: '---\nrating: 8\nlent_to: Ada\npledged_via:\n- Bo\n---\nText\n',
            fileUrl: new URL('file:///notes/Lent.md')
        })
        expect(info?.body).toBe('---\nrating: 8\n---\nText\n')
    })

    test('never read a note whose private property cannot be taken out, and the warning quotes nothing of it', async () => {
        const warn = spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            const types = tolerantEntryTypes(new Map([['.md', entryType(false)]]), KEYS, {})
            const info = await types.get('.md')?.getEntryInfo({
                contents: '---\n- lent_to: Ada\n---\nText\n',
                fileUrl: new URL('file:///notes/List.md')
            })
            expect(info).toEqual({ data: {}, body: '', slug: '', rawData: '' })
            expect(warn.mock.calls).toHaveLength(1)
            expect(String(warn.mock.calls[0]?.[0])).toContain('List.md cannot be read')
            expect(String(warn.mock.calls[0]?.[0])).not.toMatch(/Ada|lent_to/u)
        } finally {
            warn.mockRestore()
        }
    })

    test('a note that can be read is as before', async () => {
        const types = tolerantEntryTypes(new Map([['.md', entryType(false)]]), KEYS)
        const info = await types.get('.md')?.getEntryInfo({
            contents: 'Text',
            fileUrl: new URL('file:///notes/Fine.md')
        })
        expect(info).toEqual({ data: { title: 'A' }, body: 'Text', slug: '', rawData: '' })
    })
})

// Astro keeps the entries of the collection between two builds, and reads a
// note again only when its file changed. A note that one build refused can be
// read by a later one with no change of its file: another list of private
// properties, or another version of the reader (issue 6).
describe('the loader of the notes, over two builds that share the store of Astro', () => {
    let folder: string
    beforeAll(async () => {
        folder = await mkdtemp(join(tmpdir(), 'notes-loader-'))
        await writeFile(join(folder, 'Fine.md'), '---\nrating: 8\n---\nText of a fine note.\n')
        await writeFile(join(folder, 'Refused.md'), '---\nrating: 7\n---\nText of the note.\n')
        await writeFile(join(folder, 'Empty.md'), '---\nrating: 6\n---\n')
    })
    afterAll(async () => {
        await rm(folder, { recursive: true, force: true })
    })

    /** The store of one collection, as Astro gives it to a loader: an empty body is not kept. */
    function storeOfAstro() {
        const entries = new Map<string, Record<string, unknown>>()
        return {
            entries,
            store: {
                keys: () => [...entries.keys()],
                get: (id: string) => entries.get(id),
                entries: () => [...entries],
                delete: (id: string) => entries.delete(id),
                set: ({ body, ...entry }: Record<string, unknown>) => {
                    entries.set(String(entry['id']), body === '' ? entry : { ...entry, body })
                    return true
                }
            }
        }
    }

    /** One build: the names of the files that it read, after one load of the real loader of Astro. */
    async function build(
        store: object,
        refused: readonly string[],
        privateProperties = KEYS
    ): Promise<string[]> {
        const rendered: string[] = []
        const type = {
            extensions: ['.md'],
            getEntryInfo: ({ contents, fileUrl }: { contents: string; fileUrl: URL }) =>
                refused.some((name) => fileUrl.pathname.endsWith(name))
                    ? Promise.reject(new Error('refused'))
                    : Promise.resolve({
                          data: {},
                          body: contents.split('---\n')[2] ?? '',
                          slug: '',
                          rawData: ''
                      }),
            getRenderFunction: () =>
                Promise.resolve(({ id, body }: { id: string; body: string }) => {
                    rendered.push(id)
                    return Promise.resolve({ html: `<p>${body.trim()}</p>` })
                })
        }
        const root = pathToFileURL(`${folder}/`)
        const context = {
            collection: 'notes',
            config: { root, srcDir: root },
            logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
            store,
            parseData: ({ data }: { data: unknown }) => Promise.resolve(data),
            generateDigest: (text: string) => String(Bun.hash(text)),
            entryTypes: new Map([['.md', type]])
        }
        const warn = spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            await notesLoader(root, () => Promise.resolve(privateProperties)).load(
                context as unknown as LoaderContext
            )
        } finally {
            warn.mockRestore()
        }
        return rendered.sort()
    }

    test('a note that was refused gets its text when a later build can read it', async () => {
        const { entries, store } = storeOfAstro()
        await build(store, ['Refused.md'])
        expect(entries.get('Refused.md')?.['rendered']).toEqual({ html: '<p></p>' })
        await build(store, [])
        expect(entries.get('Refused.md')?.['rendered']).toEqual({
            html: '<p>Text of the note.</p>'
        })
    })

    test('a note that one list of private properties refuses gets its text with another list', async () => {
        const { entries, store } = storeOfAstro()
        const list = join(folder, 'List.md')
        await writeFile(list, '---\n- shelf: Ada\n---\nText of the list.\n')
        try {
            await build(store, [], ['shelf'])
            expect(entries.get('List.md')?.['rendered']).toEqual({ html: '<p></p>' })
            await build(store, [], ['price'])
            expect(entries.get('List.md')?.['rendered']).toEqual({
                html: '<p>Text of the list.</p>'
            })
        } finally {
            await rm(list)
        }
    })

    test('a list of private properties that cannot be read stops the build', async () => {
        const root = pathToFileURL(`${folder}/`)
        const loader = notesLoader(root, () => Promise.reject(new Error('a wrong list')))
        const { store } = storeOfAstro()
        const context = { store, entryTypes: new Map() } as unknown as LoaderContext
        expect(await rejectionOf(Promise.resolve(loader.load(context)))).toBe('a wrong list')
    })

    test('a note that has its text is not rendered again', async () => {
        const { store } = storeOfAstro()
        expect(await build(store, ['Refused.md'])).toEqual(['Empty.md', 'Fine.md', 'Refused.md'])
        expect(await build(store, [])).toEqual(['Empty.md', 'Refused.md'])
        expect(await build(store, [])).toEqual(['Empty.md'])
    })
})

// A note whose properties cannot be read is offline (issue 224): every page
// that lists notes or gives their Markdown takes them from the published
// site, which leaves such a note out, never from the manifest alone.
describe('the pages that read the notes', () => {
    test('take the notes of the published site, which leaves out a note that cannot be read', async () => {
        for (const page of ['pages/-/folder/[id].astro', 'pages/-/md/[id].md.ts']) {
            const text = await Bun.file(new URL(page, import.meta.url)).text()
            expect(text, page).toContain('publishedSite()')
            expect(text, page).not.toContain('readPublishedNotes()')
            expect(text, page).not.toMatch(/const \{ notes[^}]*\} = await readPublication\(\)/u)
        }
    })
})
