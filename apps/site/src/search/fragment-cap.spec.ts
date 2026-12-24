import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'
import * as pagefind from 'pagefind'
import type { FullTextHit } from './engine.ts'
import { cutText, FRAGMENT_TEXT_CAP } from './fragment-cap.ts'
import { pagefindEngine } from './full-text.ts'
import { writeFullTextIndex } from './search-index.ts'

// Issue 275, decision R189: the full-text fragment of a long note holds the
// start of its text only, so that a first search fits its budget. The index
// is not cut: a word past the cut still finds the note, and its excerpt is
// then the start of the note.

const CACHE = fileURLToPath(new URL('../../.cache', import.meta.url))

/** An invented sentence of eight words. */
const SENTENCE = 'the gardener waters every bed before the sun'

/**
 * The page of an invented long note: 60 sections of 80 words, about 28,000
 * characters. `marigold` is in its first lines and, three times, past the
 * cut; `quillwort` is past the cut only.
 */
function longPage(): string {
    const parts = [
        '<h1>Long garden diary</h1>',
        '<p>marigold opens the diary of the long garden</p>'
    ]
    for (let section = 1; section <= 60; section += 1) {
        parts.push(`<h2 id="section-${String(section)}">Section ${String(section)}</h2>`)
        parts.push(`<p>${Array.from({ length: 10 }, () => SENTENCE).join(' ')}</p>`)
        if (section === 50) {
            parts.push('<p>quillwort and marigold and marigold and marigold by the far wall</p>')
        }
    }
    return `<html lang="en"><body><main data-pagefind-body>${parts.join('')}</main></body></html>`
}

const SHORT_PAGE =
    '<html lang="en"><body><main data-pagefind-body><h1>Short note</h1>' +
    '<p>brambleberry jam on toast</p></main></body></html>'

const PAGES: Record<string, [file: string, html: string]> = {
    '/long-garden-diary': ['-/note/long.html', longPage()],
    '/short-note': ['-/note/short.html', SHORT_PAGE]
}

/** A Pagefind file as JSON: gzip, the signature, then the data. */
async function jsonOf(file: string): Promise<Record<string, unknown>> {
    const data = gunzipSync(await readFile(file))
    expect(new TextDecoder().decode(data.subarray(0, 12))).toBe('pagefind_dcd')
    return JSON.parse(new TextDecoder().decode(data.subarray(12))) as Record<string, unknown>
}

/** The fragments of a Pagefind folder, by file name. */
async function fragmentsOf(folder: string): Promise<Map<string, Record<string, unknown>>> {
    const fragments = new Map<string, Record<string, unknown>>()
    for (const name of (await readdir(join(folder, 'fragment'))).sort()) {
        fragments.set(name, await jsonOf(join(folder, 'fragment', name)))
    }
    return fragments
}

function contentOf(fragment: Record<string, unknown> | undefined): string {
    const content = fragment?.['content']
    if (typeof content !== 'string') throw new Error('a fragment has no text')
    return content
}

/** The fragment of a page, by the start of its text. */
function fragmentOf(
    fragments: Map<string, Record<string, unknown>>,
    start: string
): [name: string, fragment: Record<string, unknown>] {
    const found = [...fragments].find(([, fragment]) => contentOf(fragment).startsWith(start))
    if (found === undefined) throw new Error(`no fragment starts with ${start}`)
    return found
}

function textOf(hit: FullTextHit): string {
    return hit.excerpt.map((part) => part.text).join('')
}

describe('the cut of the text of a fragment', () => {
    test('is 16,384 characters', () => {
        expect(FRAGMENT_TEXT_CAP).toBe(16_384)
    })

    test('keeps a text at or under the cap', () => {
        expect(cutText('aaa bbb', 7)).toBe('aaa bbb')
        expect(cutText('', 7)).toBe('')
    })

    test('cuts at the end of the last whole word under the cap', () => {
        expect(cutText('aaa bbb ccc', 6)).toBe('aaa')
        expect(cutText('aaa bbb ccc', 7)).toBe('aaa bbb')
        expect(cutText('aaa   bbb', 5)).toBe('aaa')
        expect(cutText('aaa\nbbb ccc', 6)).toBe('aaa')
    })

    test('cuts a word longer than the cap at the cap, never inside a character', () => {
        expect(cutText('abcdefgh', 4)).toBe('abcd')
        expect(cutText('ab\u{1F33B}cd', 3)).toBe('ab')
    })
})

describe('the full-text index of a long note', () => {
    let root: string | undefined
    let capped: Map<string, Record<string, unknown>>
    let plain: Map<string, Record<string, unknown>>
    let pagefindFolder: string

    beforeAll(async () => {
        await mkdir(CACHE, { recursive: true })
        root = await mkdtemp(join(CACHE, 'fragment-cap-spec-'))
        const output = join(root, 'dist')
        const pages: Record<string, string> = {}
        for (const [path, [file, html]] of Object.entries(PAGES)) {
            pages[path] = file
            await mkdir(join(output, '-', 'note'), { recursive: true })
            await writeFile(join(output, file), html)
        }
        await writeFile(join(output, '-', 'resolver-map.json'), JSON.stringify({ pages }))
        expect(await writeFullTextIndex(output)).toBe(2)
        pagefindFolder = join(output, '-', 'search', 'pagefind')
        capped = await fragmentsOf(pagefindFolder)
        // The same pages in Pagefind alone: the index before the cut.
        const before = join(root, 'plain')
        const { index } = await pagefind.createIndex({ forceLanguage: 'en' })
        try {
            if (index === undefined) throw new Error('Pagefind does not start')
            for (const [path, [, html]] of Object.entries(PAGES)) {
                await index.addHTMLFile({ url: path, content: html })
            }
            await index.writeFiles({ outputPath: before })
        } finally {
            await pagefind.close()
        }
        plain = await fragmentsOf(before)
    }, 120_000)

    afterAll(async () => {
        // Remove only the folder that this test made.
        if (root !== undefined) await rm(root, { recursive: true, force: true })
    })

    test('holds the start of its text, cut at a word end, without the anchors past it', () => {
        const [name, fragment] = fragmentOf(capped, 'Long garden diary')
        const [plainName, whole] = fragmentOf(plain, 'Long garden diary')
        const text = contentOf(fragment)
        const wholeText = contentOf(whole)
        expect(wholeText.length).toBeGreaterThan(FRAGMENT_TEXT_CAP)
        expect(text.length).toBeLessThanOrEqual(FRAGMENT_TEXT_CAP)
        expect(text.length).toBeGreaterThan(FRAGMENT_TEXT_CAP - 50)
        expect(wholeText.startsWith(text)).toBe(true)
        expect(wholeText.charAt(text.length)).toMatch(/\s/u)
        expect(text).not.toContain('quillwort')
        const words = text.split(/\s+/u).length
        const anchors = fragment['anchors'] as { location: number }[]
        expect(anchors.length).toBeGreaterThan(10)
        expect(anchors.length).toBeLessThan((whole['anchors'] as unknown[]).length)
        expect(anchors.every((anchor) => anchor.location < words)).toBe(true)
        expect({ ...fragment, content: '', anchors: [] }).toEqual({
            ...whole,
            content: '',
            anchors: []
        })
        // Its name is a hash of its bytes: a new text has a new name.
        expect(name).not.toBe(plainName)
        expect(name).toMatch(/^en_[0-9a-f]{7,}\.pf_fragment$/u)
    })

    test('keeps the fragment of a short note as Pagefind writes it', async () => {
        const [name, fragment] = fragmentOf(capped, 'Short note')
        const [plainName, original] = fragmentOf(plain, 'Short note')
        expect(name).toBe(plainName)
        expect(fragment).toEqual(original)
        expect([...capped.keys()].length).toBe(2)
        // One metadata file, the one that the entry names.
        const entry = JSON.parse(
            await readFile(join(pagefindFolder, 'pagefind-entry.json'), 'utf8')
        ) as { languages: Record<string, { hash: string }> }
        const metas = (await readdir(pagefindFolder)).filter((file) => file.endsWith('.pf_meta'))
        expect(metas).toEqual([`pagefind.${entry.languages['en']?.hash ?? ''}.pf_meta`])
    })

    test('finds the note by a word past the cut, with the start of the note as its excerpt', async () => {
        const engine = await pagefindEngine(`${pathToFileURL(pagefindFolder).href}/`)()
        const found = await engine.search('quillwort')
        expect(found.total).toBe(1)
        const [hit] = await found.hits(0, 10)
        if (hit === undefined) throw new Error('no hit')
        expect(hit.path).toBe('/long-garden-diary')
        expect(hit.excerpt.some((part) => part.marked)).toBe(false)
        expect(textOf(hit)).toStartWith('Long garden diary. marigold opens the diary')
        expect(textOf(hit).split(' ').length).toBe(30)

        // A word before and past the cut: the excerpt shows it before the cut.
        const [both] = await (await engine.search('marigold')).hits(0, 10)
        if (both === undefined) throw new Error('no hit')
        expect(both.excerpt.filter((part) => part.marked).map((part) => part.text)).toEqual([
            'marigold'
        ])
        expect(textOf(both)).toContain('marigold opens the diary')

        // A word before the cut only: the excerpt of Pagefind.
        const [before] = await (await engine.search('opens')).hits(0, 10)
        expect(before?.excerpt.find((part) => part.marked)?.text).toBe('opens')

        const [short] = await (await engine.search('brambleberry')).hits(0, 10)
        expect(short?.path).toBe('/short-note')
        expect(short?.excerpt.find((part) => part.marked)?.text).toBe('brambleberry')
    })
})

describe('the full-text index of a site with no note', () => {
    test('has no fragment to cut', async () => {
        await mkdir(CACHE, { recursive: true })
        const output = await mkdtemp(join(CACHE, 'fragment-cap-spec-'))
        try {
            await mkdir(join(output, '-'))
            await writeFile(join(output, '-', 'resolver-map.json'), JSON.stringify({ pages: {} }))
            expect(await writeFullTextIndex(output)).toBe(0)
        } finally {
            // Remove only the folder that this test made.
            await rm(output, { recursive: true, force: true })
        }
    }, 120_000)
})
