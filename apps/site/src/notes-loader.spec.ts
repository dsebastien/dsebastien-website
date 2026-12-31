import { describe, expect, spyOn, test } from 'bun:test'
import { tolerantEntryTypes } from './notes-loader.ts'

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

describe('the entry types of the notes', () => {
    test('a note whose properties cannot be read gets no data, and the build goes on', async () => {
        const types = tolerantEntryTypes(new Map([['.md', entryType(true)]]))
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
                const types = tolerantEntryTypes(new Map([['.md', entryType(true)]]), environment)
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
        const types = tolerantEntryTypes(new Map([['.md', entryType(false)]]))
        const info = await types.get('.md')?.getEntryInfo({
            contents: '---\nrating: 8\nlent_to: Ada\npledged_via:\n- Bo\n---\nText\n',
            fileUrl: new URL('file:///notes/Lent.md')
        })
        expect(info?.body).toBe('---\nrating: 8\n---\nText\n')
    })

    test('never read a note whose private property cannot be taken out, and the warning quotes nothing of it', async () => {
        const warn = spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            const types = tolerantEntryTypes(new Map([['.md', entryType(false)]]), {})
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
        const types = tolerantEntryTypes(new Map([['.md', entryType(false)]]))
        const info = await types.get('.md')?.getEntryInfo({
            contents: 'Text',
            fileUrl: new URL('file:///notes/Fine.md')
        })
        expect(info).toEqual({ data: { title: 'A' }, body: 'Text', slug: '', rawData: '' })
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
