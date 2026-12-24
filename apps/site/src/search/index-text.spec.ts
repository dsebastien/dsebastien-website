import { afterAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as pagefind from 'pagefind'
import { pagefindEngine } from './full-text.ts'
import { indexedHtml } from './index-text.ts'

// Issue 275, decision R192: the full-text index reads no web address, no path
// of a file as a property value and no image, and the page does not change.

const CACHE = fileURLToPath(new URL('../../.cache', import.meta.url))

/** The page of an invented note, with its addresses, paths and images. */
const PAGE =
    '<html lang="en"><head><script>const a = "https://kept.example.org"</script></head><body>' +
    '<dl><dd class="value" data-pagefind-body="">' +
    '<a class="link" href="https://seeds.example.org/catalog">https://seeds.example.org/catalog</a>' +
    '<ul><li>Garden stuff/Pictures of beds/Red bed (2).webp</li>' +
    '<li><a href="/-/attachments/0a1b/">orchard.png</a></li>' +
    '<li><a href="/-/attachments/0a1b/">Plan of the orchard</a></li></ul></dd></dl>' +
    '<article data-pagefind-body="">' +
    '<p>Read <a href="https://soil.example.org/a">the soil guide</a>, then ' +
    'https://worms.example.org/bin?size=2. Water.</p>' +
    '<pre><code><span>"https://api.example.org/beds"</span></code></pre>' +
    '<p><img src="/-/attachments/9f8e/" alt="Trellis > north.webp"> mulch</p>' +
    '<p><img src="/-/attachments/7c6d/" alt="Espalier of pears"></p>' +
    '<p>Keep and/or compost.</p></article></body></html>'

describe('the text of a page that the index reads', () => {
    const read = indexedHtml(PAGE)

    test('has no web address as text, and keeps the labels and the targets of the links', () => {
        expect(read).toContain('<a class="link" href="https://seeds.example.org/catalog"></a>')
        expect(read).toContain('<a href="https://soil.example.org/a">the soil guide</a>, then ')
        expect(read).toContain('then . Water.')
        expect(read).not.toContain('worms.example')
        expect(read).not.toContain('api.example')
    })

    test('has no path of a file as a property value', () => {
        expect(read).not.toContain('Red bed')
        expect(read).not.toContain('orchard.png')
        expect(read).toContain('Plan of the orchard')
        expect(read).toContain('Keep and/or compost.')
    })

    test('keeps scripts and attributes, and leaves each image out of the index', () => {
        expect(read).toContain('const a = "https://kept.example.org"')
        expect(read).toContain(
            '<img data-pagefind-ignore="all" src="/-/attachments/9f8e/" alt="Trellis > north.webp">'
        )
    })

    test('has the alternative text of each image as text, without a file extension', () => {
        expect(read).toContain('alt="Trellis > north.webp"> Trellis &gt; north  mulch')
        expect(read).toContain('alt="Espalier of pears"> Espalier of pears </p>')
        const ignored = '<p><img data-pagefind-ignore="" alt="Hidden bed"></p>'
        expect(indexedHtml(ignored)).not.toContain('> Hidden bed')
    })
})

describe('the built index', () => {
    let folder = ''

    afterAll(async () => {
        if (folder !== '') await rm(folder, { recursive: true, force: true })
    })

    test('finds the words of the page, and no word of an address, a path or an image', async () => {
        await mkdir(CACHE, { recursive: true })
        folder = await mkdtemp(join(CACHE, 'index-text-'))
        const { index } = await pagefind.createIndex({ forceLanguage: 'en' })
        await index?.addHTMLFile({ url: '/Beds', content: indexedHtml(PAGE) })
        await index?.writeFiles({ outputPath: folder })
        await pagefind.close()
        const engine = await pagefindEngine(`${pathToFileURL(folder).href}/`)()
        const found = async (word: string): Promise<number> => (await engine.search(word)).total
        // The last words are the alternative texts: the first image and another.
        for (const word of ['soil', 'mulch', 'orchard', 'water', 'trellis', 'espalier']) {
            expect([word, await found(word)]).toEqual([word, 1])
        }
        for (const word of ['worms', 'seeds', 'attachments9f8e', 'webp']) {
            expect([word, await found(word)]).toEqual([word, 0])
        }
    })
})
