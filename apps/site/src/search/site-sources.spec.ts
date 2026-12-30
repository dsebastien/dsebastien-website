import { afterEach, describe, expect, test } from 'bun:test'
import { rejectionOf } from '@dsebastien-website/testing'
import { siteSources, titleSources } from './site-sources.ts'
import { noindexFileOf, titleFilesOf } from './title-files.ts'
import { titleIndexOf, type TitleEntry } from './titles.ts'

// The files of the title index as the page reads them (issue 100, point 8):
// a part by the name that the keys file gives it, and a part that is gone
// (a new publication) makes the next read of the keys fetch them again.

const ENTRIES: TitleEntry[] = [
    { path: '/Compost', title: 'Compost', aliases: [], type: '' },
    { path: '/Tomato', title: 'Tomato', aliases: [], type: '' }
]

const real = globalThis.fetch

afterEach(() => {
    globalThis.fetch = real
})

/** A host of these files, by path, that records each request. */
function host(files: Map<string, string>): string[] {
    const asked: string[] = []
    globalThis.fetch = ((path: string) => {
        asked.push(path)
        const text = files.get(path)
        return Promise.resolve(
            text === undefined ? new Response('', { status: 404 }) : new Response(text)
        )
    }) as typeof fetch
    return asked
}

/** The files of a build of these entries, under `/t`. */
function build(entries: readonly TitleEntry[]): Map<string, string> {
    const files = titleFilesOf(titleIndexOf(entries))
    return new Map([
        ['/t.json', files.keys],
        ['/noindex.json', noindexFileOf(['/Tomato'])],
        ...[...files.parts].map(([name, text]): [string, string] => [`/t/${name}.json`, text])
    ])
}

describe('the sources of the title index', () => {
    test('read a part by the name that the keys file gives it', async () => {
        const files = build(ENTRIES)
        const asked = host(files)
        const sources = siteSources('/t', '/f/')
        expect(await sources.keys()).toEqual({ co: true, to: true })
        expect((await sources.part('co'))?.map((row) => row[0])).toEqual(['Compost'])
        expect(asked[0]).toBe('/t.json')
        expect(asked[1]).toMatch(/^\/t\/636f\.[0-9a-f]{8}\.json$/u)
        // A search loads no list of noindex paths (issue 275).
        expect(asked).toHaveLength(2)
    })

    test('keep the descriptions of a part, and leave out a row that they do not know (issue 300)', async () => {
        const files = build([
            { path: '/Compost', title: 'Compost', aliases: [], type: '', description: 'What rots.' }
        ])
        const name = [...files.keys()].find((path) => path.startsWith('/t/')) ?? ''
        const rows = JSON.parse(files.get(name) ?? '[]') as unknown[]
        files.set(name, JSON.stringify([...rows, ['one cell'], ['a', 'b', 'c', 'd', 'e'], [1, 2]]))
        host(files)
        expect(await siteSources('/t', '/f/').part('co')).toEqual([
            ['Compost', '/Compost', ''],
            ['/Compost', 'What rots.']
        ])
    })

    test('read the noindex list from its own file, only when it is asked for (issue 275)', async () => {
        const asked = host(build(ENTRIES))
        const sources = siteSources('/t', '/f/')
        expect(await sources.noindex()).toEqual(['/Tomato'])
        expect(asked).toEqual(['/noindex.json'])
    })

    test('give no rows for a part that is gone, and read the keys again after it', async () => {
        const files = build(ENTRIES)
        const asked = host(files)
        const sources = siteSources('/t', '/f/')
        await sources.keys()
        // A new publication: other names for the parts.
        const next = build([...ENTRIES, { path: '/Cover', title: 'Cover', aliases: [], type: '' }])
        files.clear()
        for (const [path, text] of next) files.set(path, text)
        expect(await sources.part('co')).toBeUndefined()
        expect(await sources.keys()).toEqual({ co: true, to: true })
        expect((await sources.part('co'))?.map((row) => row[0])).toEqual(['Compost', 'Cover'])
        expect(asked.filter((path) => path === '/t.json')).toHaveLength(2)
    })

    test('read a part of the build of the keys that the search holds, never of a newer one', async () => {
        const files = build(ENTRIES)
        host(files)
        const sources = siteSources('/t', '/f/')
        const old = await sources.keys()
        const next = build([...ENTRIES, { path: '/Cover', title: 'Cover', aliases: [], type: '' }])
        files.clear()
        for (const [path, text] of next) files.set(path, text)
        // Another reader (the random note of the palette) reads the new keys first.
        expect(await sources.part('co')).toBeUndefined()
        expect(await sources.keys()).toEqual({ co: true, to: true })
        // The old keys still name the old part: it is gone, not the new one.
        expect(await sources.part('co', old)).toBeUndefined()
    })

    test('read the files through another way of reading, when it is given (issue 218)', async () => {
        const files = build(ENTRIES)
        const asked: string[] = []
        const sources = titleSources('/t', (path) => {
            asked.push(path)
            const text = files.get(path)
            return Promise.resolve(
                text === undefined ? new Response('', { status: 404 }) : new Response(text)
            )
        })
        expect(await sources.keys()).toEqual({ co: true, to: true })
        expect((await sources.part('to'))?.map((row) => row[0])).toEqual(['Tomato'])
        expect(asked).toHaveLength(2)
    })

    test('give no rows for a key that the keys file does not name', async () => {
        host(build(ENTRIES))
        expect(await siteSources('/t', '/f/').part('zz')).toBeUndefined()
    })

    test('fail on any other error of a part', async () => {
        const files = build(ENTRIES)
        host(files)
        const sources = siteSources('/t', '/f/')
        await sources.keys()
        globalThis.fetch = (() =>
            Promise.resolve(new Response('', { status: 503 }))) as unknown as typeof fetch
        expect(await rejectionOf(sources.part('co'))).toContain('503')
    })
})
