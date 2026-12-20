import { describe, expect, test } from 'bun:test'
import { noindexFileOf, titleFilesOf } from './title-files.ts'
import { partFile, titleIndexOf, type TitleEntry } from './titles.ts'

// The files of the title index (issue 100, point 8): each part is named by
// its key and a hash of what it holds, and the keys file names them, so an
// open page of an older build never reads a part of a newer one.

function entry(title: string): TitleEntry {
    return { path: `/${title}`, title, aliases: [], type: '' }
}

const ENTRIES = [entry('Compost'), entry('Compost tea'), entry('Tomato')]

/** The keys file as the page reads it. */
function keysOf(text: string): {
    v: number
    keys: Record<string, boolean>
    parts: Record<string, string>
} {
    return JSON.parse(text) as ReturnType<typeof keysOf>
}

describe('the files of the title index', () => {
    test('name each part by its key and a hash, and the keys file names them', () => {
        const files = titleFilesOf(titleIndexOf(ENTRIES))
        const read = keysOf(files.keys)
        expect(read.v).toBe(2)
        expect(read.keys).toEqual({ co: true, te: true, to: true })
        // The keys file holds no list of noindex paths: a search never needs it (issue 275).
        expect(Object.keys(read)).toEqual(['v', 'keys', 'parts'])
        expect(Object.keys(read.parts).sort()).toEqual(['co', 'te', 'to'])
        for (const [key, hash] of Object.entries(read.parts)) {
            expect(hash).toMatch(/^[0-9a-f]{8}$/u)
            const text = files.parts.get(`${partFile(key)}.${hash}`)
            expect(text).toBe(JSON.stringify(titleIndexOf(ENTRIES).parts.get(key)))
        }
        expect(files.parts.size).toBe(3)
    })

    test('keep the same names and bytes when nothing changed', () => {
        const one = titleFilesOf(titleIndexOf(ENTRIES))
        const two = titleFilesOf(titleIndexOf(ENTRIES.map((item) => ({ ...item }))))
        expect(two.keys).toBe(one.keys)
        expect([...two.parts]).toEqual([...one.parts])
    })

    test('give a new name only to a part that changed', () => {
        const before = keysOf(titleFilesOf(titleIndexOf(ENTRIES)).keys).parts
        const after = keysOf(
            titleFilesOf(titleIndexOf([...ENTRIES, entry('Tomato soup')])).keys
        ).parts
        expect(after['co']).toBe(before['co'])
        expect(after['to']).not.toBe(before['to'])
        expect(after['so']).toBeDefined()
    })

    test('give a new name to a part that was complete and is now split', () => {
        const many = Array.from({ length: 30 }, (_, index) => entry(`Compost ${String(index)}`))
        const complete = titleFilesOf(titleIndexOf(many, { partBytes: 100_000 }))
        const split = titleFilesOf(titleIndexOf(many, { partBytes: 500, rowsOfSplitPart: 30 }))
        expect(keysOf(complete.keys).keys['co']).toBe(true)
        expect(keysOf(split.keys).keys['co']).toBe(false)
        // The same rows, but a page of the old keys would stop at the split part: a new name.
        expect(keysOf(split.keys).parts['co']).not.toBe(keysOf(complete.keys).parts['co'])
    })
})

describe('the file of the noindex list (issue 275)', () => {
    test('holds the paths in their order, apart from the keys file', () => {
        const text = noindexFileOf(['/Cover', '/Tomato'])
        expect(JSON.parse(text)).toEqual({ v: 1, noindex: ['/Cover', '/Tomato'] })
        expect(titleFilesOf(titleIndexOf(ENTRIES)).keys).not.toContain('/Tomato')
    })
})
