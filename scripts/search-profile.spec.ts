import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as pagefind from 'pagefind'
import { searchProfileOf } from './search-profile.ts'

// Issue 275: the profile of a built full-text index gives the numbers that
// the invented data of `bun run budgets:search` copies, and never a word.
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const COMMAND = join(ROOT, 'scripts', 'search-profile.ts')

/** Four invented pages: one word in three of them, three times in the first. */
const PAGES = ['kettle kettle kettle lamp of it', 'kettle lamp', 'kettle desk', 'stool'] as const

let folder: string | undefined

function index(): string {
    if (folder === undefined) throw new Error('the index is not built')
    return join(folder, 'pagefind')
}

async function sizesOf(path: string): Promise<number[]> {
    const names = await readdir(path)
    return Promise.all(names.map(async (name) => (await stat(join(path, name))).size))
}

beforeAll(async () => {
    const cache = join(ROOT, '.cache')
    await mkdir(cache, { recursive: true })
    folder = await mkdtemp(join(cache, 'search-profile-spec-'))
    const { index: created } = await pagefind.createIndex({ forceLanguage: 'en' })
    if (created === undefined) throw new Error('Pagefind did not start')
    for (const [number, content] of PAGES.entries()) {
        // The last page is a page of HTML whose word is a heading: an anchor of its fragment.
        await (number < PAGES.length - 1
            ? created.addCustomRecord({ url: `/page-${String(number)}`, content, language: 'en' })
            : created.addHTMLFile({
                  url: `/page-${String(number)}`,
                  content: `<html lang="en"><body><main data-pagefind-body><h2 id="one">${content}</h2></main></body></html>`
              }))
    }
    await created.writeFiles({ outputPath: index() })
    await pagefind.close()
}, 60_000)

afterAll(async () => {
    // Remove only a folder that this test made.
    if (folder !== undefined) await rm(folder, { recursive: true, force: true })
})

describe('the profile of a full-text index', () => {
    test('counts the pages, the words and the words of each page', async () => {
        const profile = await searchProfileOf(index())

        expect(profile.pages).toBe(4)
        expect(profile.words).toBe(6)
        expect(profile.wordsPerPage).toEqual([1, 1, 2, 2, 2, 6, 6, 6])
        expect(profile.anchorsPerPage).toEqual([0, 0, 0, 0, 0, 1, 1, 1])
    })

    test('gives the pages, the occurrences and the length of the most frequent words', async () => {
        const profile = await searchProfileOf(index())

        // The word of three pages, 5 times in them, has 4 letters or more.
        expect(profile.frequentWords[0]).toEqual([3, 1.7, 1])
        expect(profile.frequentWords[1]).toEqual([2, 1, 1])
        // The short words count, but not as words of 4 letters or more.
        expect(profile.frequentWords.filter((word) => word[2] === 0)).toEqual([
            [1, 1, 0],
            [1, 1, 0]
        ])
        expect(profile.frequentWords).toHaveLength(6)
        // The least frequent word closes the spread.
        expect(profile.wordSpread.at(-1)).toEqual([6, 1])
    })

    test('gives the bytes of the files that a first search loads', async () => {
        const profile = await searchProfileOf(index())
        const fragments = await sizesOf(join(index(), 'fragment'))
        const chunks = await sizesOf(join(index(), 'index'))
        const meta = (await readdir(index())).find((name) => name.endsWith('.pf_meta')) ?? ''

        expect(profile.metaBytes).toBe((await stat(join(index(), meta))).size)
        expect(profile.chunks).toBe(chunks.length)
        expect(profile.chunkBytes).toBe(chunks.reduce((sum, size) => sum + size, 0))
        // A small index has one chunk: each frequent word loads it.
        expect(chunks).toHaveLength(1)
        const chunk = chunks[0] ?? 0
        expect(profile.frequentChunkBytes).toEqual([chunk, chunk, chunk, chunk])
        expect(profile.fragmentBytes[0]).toBe(Math.min(...fragments))
        expect(profile.fragmentBytes.at(-1)).toBe(Math.max(...fragments))
        expect(profile.fragmentBytes).toHaveLength(8)
    })

    test('reads the folder of the search of a built site too', async () => {
        if (folder === undefined) throw new Error('the index is not built')

        expect(await searchProfileOf(folder)).toEqual(await searchProfileOf(index()))
    })

    test('prints numbers only, never a word of the index', async () => {
        const child = Bun.spawn(['bun', COMMAND, index()], { stdout: 'pipe', stderr: 'pipe' })
        const output = await new Response(child.stdout).text()

        expect(await child.exited).toBe(0)
        expect(JSON.parse(output)).toEqual(await searchProfileOf(index()))
        for (const word of ['kettle', 'kettl', 'lamp', 'desk', 'stool']) {
            expect(output.toLowerCase()).not.toContain(word)
        }
    })

    test('refuses a folder without a full-text index', async () => {
        if (folder === undefined) throw new Error('the index is not built')

        const error = await searchProfileOf(join(folder, 'missing')).catch(
            (caught: unknown) => caught
        )

        expect(String(error)).toContain('no full-text index')
    })
})
