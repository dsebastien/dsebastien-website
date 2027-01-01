import { describe, expect, test } from 'bun:test'
import { prefixedPage, prefixedPreload, prefixedScript, prefixedText } from './prefix.ts'

describe('the prefix of a part', () => {
    test('goes in front of each address of the site in a page', () => {
        expect(
            prefixedPage(
                '<a href="/Garden/Soil">x</a><script src="/_astro/page.js"></script><a href="/">y</a>',
                '/fr'
            )
        ).toBe(
            '<a href="/fr/Garden/Soil">x</a><script src="/fr/_astro/page.js"></script><a href="/fr/">y</a>'
        )
        expect(
            prefixedPage('<link rel="canonical" href="https://notes.dsebastien.net/Soil">', '/fr')
        ).toBe('<link rel="canonical" href="https://notes.dsebastien.net/fr/Soil">')
    })

    test('leaves what the root serves for both parts, and other sites', () => {
        for (const html of [
            '<img src="/-/attachments/ab/Photo.webp">',
            '<link href="/.well-known/ai-catalog.json">',
            '<a href="//example.com/x">x</a>',
            '<a href="https://example.com/x">x</a>',
            '<a href="#part">x</a>',
            '<p>the folder "/Garden"</p>',
            '<option value="/Garden">x</option>'
        ]) {
            expect(prefixedPage(html, '/fr')).toBe(html)
        }
    })

    test('goes into the literals of a script, and into the addresses of a text file', () => {
        expect(prefixedScript('a=`/-/search`;b="/_astro/x.css";c="/-/attachments/"', '/fr')).toBe(
            'a=`/fr/-/search`;b="/fr/_astro/x.css";c="/-/attachments/"'
        )
        expect(prefixedText('<loc>https://notes.dsebastien.net/Soil</loc>', '/fr')).toBe(
            '<loc>https://notes.dsebastien.net/fr/Soil</loc>'
        )
    })

    test('goes into the addresses of the preload helper, or stops', () => {
        expect(prefixedPreload('t=function(e){return`/`+e}', '/fr')).toBe(
            't=function(e){return`/fr/`+e}'
        )
        expect(() => prefixedPreload('t=function(e){return e}', '/fr')).toThrow('another form')
    })
})
