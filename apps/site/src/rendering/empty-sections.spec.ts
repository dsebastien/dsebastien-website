import { describe, expect, test } from 'bun:test'
import { fromHtml } from 'hast-util-from-html'
import { toHtml } from 'hast-util-to-html'
import { withoutEmptySections } from './empty-sections.ts'

// A heading with nothing under it does not show (PAGE-15, issue 297).

function kept(html: string): string {
    const tree = fromHtml(html, { fragment: true })
    return toHtml({ ...tree, children: withoutEmptySections(tree.children) })
}

describe('the empty sections of a note', () => {
    test('go, with their heading, at the start, in the middle and at the end', () => {
        expect(kept('<h2>A</h2><h2>B</h2><p>Text</p><h2>C</h2><h2>D</h2>')).toBe(
            '<h2>B</h2><p>Text</p>'
        )
        expect(kept('<p>Text</p><h2>A</h2>\n')).toBe('<p>Text</p>')
    })

    // The author on issue 297: hiding headings must never make a page blank.
    test('stay when nothing else would be left', () => {
        for (const html of ['<h2>A</h2><h2>B</h2>', '<h2>A</h2><ul><li></li></ul>', '']) {
            expect(kept(html)).toBe(html)
        }
    })

    test('stay when their heading is an H1', () => {
        const html = '<p>Text</p><h1>A</h1><h1>B</h1><p>Text</p>'
        expect(kept(html)).toBe(html)
        expect(kept('<h1>A</h1><h2>B</h2>')).toBe('<h1>A</h1>')
    })

    test('count a lone marker of a list, a task with no text, a line and a rule as nothing', () => {
        for (const nothing of [
            '<ul><li></li></ul>',
            '<ul>\n<li>\n<ul><li> </li></ul></li></ul>',
            '<ul><li><input type="checkbox" disabled> </li></ul>',
            '<p> <br></p>',
            '<hr>',
            '<blockquote><p></p></blockquote>',
            '<!-- a note of the author -->'
        ]) {
            expect(kept(`<p>Text</p><h2>A</h2>${nothing}<h2>B</h2><p>End</p>`), nothing).toBe(
                '<p>Text</p><h2>B</h2><p>End</p>'
            )
        }
    })

    test('keep a heading over an image, a player, a diagram, code, a card or an embed', () => {
        for (const content of [
            '<p><img src="/a.png" alt=""></p>',
            '<video src="/a.mp4"></video>',
            '<svg></svg>',
            '<pre><code>a</code></pre>',
            '<div class="link-cards"></div>',
            '<div class="note-embed"><p>Text</p></div>',
            '<table></table>',
            '<ul><li></li><li>One</li></ul>'
        ]) {
            const html = `<h2>A</h2>${content}`
            expect(kept(html), content).toBe(html)
        }
    })

    test('keep a heading over a lower one that stays, and drop it when nothing stays under it', () => {
        const full = '<h2>A</h2><h3>B</h3><p>Text</p>'
        expect(kept(full)).toBe(full)
        expect(kept('<h2>A</h2><h3>B</h3><h2>C</h2><p>Text</p>')).toBe('<h2>C</h2><p>Text</p>')
        expect(kept('<h2>A</h2><h3>B</h3><h3>C</h3><p>Text</p>')).toBe(
            '<h2>A</h2><h3>C</h3><p>Text</p>'
        )
        expect(kept('<h3>A</h3><h2>B</h2><p>Text</p>')).toBe('<h2>B</h2><p>Text</p>')
    })

    test('keep a heading that holds a link or an image', () => {
        for (const html of [
            '<h2><a href="/Pond">Pond</a></h2>',
            '<h2><strong><img src="/a.png" alt=""></strong></h2>'
        ]) {
            expect(kept(html)).toBe(html)
        }
    })

    test('go from an embedded note too', () => {
        expect(
            kept('<h2>A</h2><div class="note-embed"><p>Text</p><h3>B</h3><ul><li></li></ul></div>')
        ).toBe('<h2>A</h2><div class="note-embed"><p>Text</p></div>')
        const title = '<div class="note-embed"><h2>Pond</h2></div>'
        expect(kept(title)).toBe(title)
    })

    test('leave a text with no heading as it is', () => {
        const html = '<ul><li></li></ul><p>Text</p>'
        expect(kept(html)).toBe(html)
    })
})
