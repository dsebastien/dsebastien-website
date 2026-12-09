import { describe, expect, test } from 'bun:test'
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

    test('a note that can be read is as before', async () => {
        const types = tolerantEntryTypes(new Map([['.md', entryType(false)]]))
        const info = await types.get('.md')?.getEntryInfo({
            contents: 'Text',
            fileUrl: new URL('file:///notes/Fine.md')
        })
        expect(info).toEqual({ data: { title: 'A' }, body: 'Text', slug: '', rawData: '' })
    })
})
