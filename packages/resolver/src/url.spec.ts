import { describe, expect, test } from 'bun:test'
import {
    attachmentPath,
    backlinksPath,
    canonicalPath,
    FOLDERS_DATA_PATH,
    FOLDERS_PATH,
    GRAPH_DATA_PATH,
    GRAPH_FACTS_PATH,
    GRAPH_PATH,
    LIBRARY_PATH,
    otherNotesPath,
    pageMarkdownPath,
    pageOfMarkdownPath,
    recentPath,
    recentTypePath,
    tagPagePath,
    tagPath,
    typeHubPath,
    TYPES_PATH,
    TAGS_PATH,
    RECENT_PATH,
    tagLetterPath
} from './url.ts'

// URL-01 of the spec: the canonical URL of a note is the URL that it has
// today. Each segment of the vault path is percent-encoded, then `%20` is
// written as `+`. A literal `+` in a name is `%2B`.
//
// The expected paths are written by hand, with the UTF-8 bytes of each
// character.
describe('canonical path of a note', () => {
    test.each([
        [
            'a note in a folder',
            '10 Garden/Frost dates explained.md',
            '/10+Garden/Frost+dates+explained'
        ],
        ['a note at the root', 'Welcome.md', '/Welcome'],
        [
            'a folder with a dot',
            '20 Library/20.02 Recipes/Mint.md',
            '/20+Library/20.02+Recipes/Mint'
        ],
        ['a literal plus', 'Salt + pepper crust.md', '/Salt+%2B+pepper+crust'],
        ['a percent sign', '100% rye bread.md', '/100%25+rye+bread'],
        ['an ampersand', 'Bread & butter pickles.md', '/Bread+%26+butter+pickles'],
        [
            'accents and an apostrophe',
            "Crème brûlée à l'érable.md",
            "/Cr%C3%A8me+br%C3%BBl%C3%A9e+%C3%A0+l'%C3%A9rable"
        ],
        ['an ending like a file extension', 'Sprout.js.md', '/Sprout.js'],
        ['a name with no ASCII letter', '日本の庭.md', '/%E6%97%A5%E6%9C%AC%E3%81%AE%E5%BA%AD'],
        ['a character above U+FFFF', '🌱 Seedlings.md', '/%F0%9F%8C%B1+Seedlings']
    ])('%s', (_case, vaultPath, expected) => {
        expect(canonicalPath(vaultPath)).toBe(expected)
    })

    test('is refused for a path that is not a note', () => {
        expect(() => canonicalPath('Attachments/garden-plan.png')).toThrow('note')
    })
})

// URL-15 of the spec, first part: the content-hashed URL of an attachment,
// which pages use. It keeps the readable name of the file. The stable URL
// that follows the vault path comes with the slice of the URL contract.
describe('hashed path of an attachment', () => {
    const KEY = 'a9526809f9da4f3a083bceb07247ac2633b41de1ddf9cad8d37e0a518b550a33'

    test.each([
        ['a plain name', 'Attachments/garden-plan.png', `/-/attachments/${KEY}/garden-plan.png`],
        ['a name with a space', 'Pond video.mp4', `/-/attachments/${KEY}/Pond%20video.mp4`],
        [
            'a literal plus and a percent sign',
            'a+b 100%.pdf',
            `/-/attachments/${KEY}/a%2Bb%20100%25.pdf`
        ],
        ['a name outside ASCII', 'Plans/Étang.webp', `/-/attachments/${KEY}/%C3%89tang.webp`]
    ])('%s', (_case, vaultPath, expected) => {
        expect(attachmentPath(`sha256:${KEY}`, vaultPath)).toBe(expected)
    })

    test('is refused for a hash in another form', () => {
        expect(() => attachmentPath('sha256:../../etc', 'a.png')).toThrow('hash')
        expect(() => attachmentPath(KEY, 'a.png')).toThrow('hash')
    })
})

// The page of a tag (NAV-04): a tag of the text of a note and a tag of its
// properties lead to the same path, in small letters, one segment per level.
describe('path of the page of a tag', () => {
    test.each([
        ['a plain tag', 'garden', '/-/tags/garden'],
        ['a tag with levels', 'topic/water', '/-/tags/topic/water'],
        ['capital letters', 'Topic/Water', '/-/tags/topic/water'],
        ['a letter outside ASCII', 'ÉTÉ', '/-/tags/%C3%A9t%C3%A9'],
        ['an underscore and a hyphen', 'type/permanent_note-v2', '/-/tags/type/permanent_note-v2'],
        ['a decomposed accent, composed', 'E\u0301te\u0301', '/-/tags/%C3%A9t%C3%A9']
    ])('%s', (_case, tag, expected) => {
        expect(tagPath(tag)).toBe(expected)
    })
})

// The pages of a tag and of a type hub (NAV-03, NAV-04, decision R61): page 1
// has no number, a later page ends with `/page/<number>`.
describe('paths of the pages of a list', () => {
    test('page 1 of a tag is the path of the tag', () => {
        expect(tagPagePath('Media/Movie', 1)).toBe('/-/tags/media/movie')
    })

    test('a later page of a tag ends with its number', () => {
        expect(tagPagePath('media/movie', 2)).toBe('/-/tags/media/movie/page/2')
    })

    test('page 1 of a type hub has no number, a later page ends with its number', () => {
        expect(typeHubPath('movies', 1)).toBe('/-/types/movies')
        expect(typeHubPath('permanent-notes', 49)).toBe('/-/types/permanent-notes/page/49')
    })

    test('is refused for a name that is not a canonical name of a note type', () => {
        expect(() => typeHubPath('../movies', 1)).toThrow('canonical name')
        expect(() => typeHubPath('Movies', 1)).toThrow('canonical name')
    })

    test('is refused for a page that is not a whole number from 1', () => {
        expect(() => typeHubPath('movies', 0)).toThrow('page')
        expect(() => tagPagePath('garden', 1.5)).toThrow('page')
    })

    test('the library is a generated page', () => {
        expect(LIBRARY_PATH).toBe('/-/library')
    })

    // Issue 236: the parents of the type hubs, the tag pages and the recent lists.
    test('the parents of the lists are generated pages', () => {
        expect(TYPES_PATH).toBe('/-/types')
        expect(TAGS_PATH).toBe('/-/tags')
        expect(RECENT_PATH).toBe('/-/recent')
    })

    test('a page of the tags of a letter is under the tag index, with a path that no tag has', () => {
        expect(tagLetterPath('b')).toBe('/-/tags/letter/b')
        expect(tagLetterPath('other')).toBe('/-/tags/letter/other')
        for (const letter of ['B', 'ab', 'é', '', '1']) {
            expect(() => tagLetterPath(letter), letter).toThrow('letter')
        }
    })

    test('the graph is a generated page, with its data file under its path (issue 52)', () => {
        expect(GRAPH_PATH).toBe('/-/graph')
        expect(GRAPH_DATA_PATH).toBe('/-/graph/data.json')
        expect(GRAPH_FACTS_PATH).toBe('/-/graph/facts.json')
    })

    test('the folder tree is a generated page, with its data file under its path (issue 205)', () => {
        expect(FOLDERS_PATH).toBe('/-/folders')
        expect(FOLDERS_DATA_PATH).toBe('/-/folders/data.json')
    })

    test('the list of the notes with no type has its pages too', () => {
        expect(otherNotesPath(1)).toBe('/-/other')
        expect(otherNotesPath(3)).toBe('/-/other/page/3')
    })
})

// The recent pages (NAV-05, decision R62): the two lists with their pages,
// and the filter of a note type, one page.
describe('paths of the recent pages', () => {
    test('the two lists have their pages', () => {
        expect(recentPath('added', 1)).toBe('/-/recent/added')
        expect(recentPath('updated', 10)).toBe('/-/recent/updated/page/10')
    })

    test('the filter of a note type is one page under its list', () => {
        expect(recentTypePath('added', 'movies')).toBe('/-/recent/added/movies')
        expect(recentTypePath('updated', 'permanent-notes')).toBe(
            '/-/recent/updated/permanent-notes'
        )
    })

    test('is refused for a name that is not a canonical name of a note type', () => {
        expect(() => recentTypePath('added', '../x')).toThrow('canonical name')
    })
})

// The page with every backlink of a note (PAGE-03): a generated page, named
// by the identity of the note.
describe('path of the page with the backlinks of a note', () => {
    test('is under the prefix of the generated pages, with the identity of the note', () => {
        expect(backlinksPath('203d446940c02032')).toBe('/-/backlinks/203d446940c02032')
    })

    test('is refused for a text that is not the identity of a note', () => {
        expect(() => backlinksPath('../203d446940c02032')).toThrow('identity')
        expect(() => backlinksPath('Garden')).toThrow('identity')
    })
})

// Issue 215: the Markdown form of a page that is no note.
describe('path of the Markdown form of a page', () => {
    test.each([
        ['/', '/-/md/-/index.md'],
        ['/-/library', '/-/md/-/library.md'],
        ['/-/types/movies/page/2', '/-/md/-/types/movies/page/2.md'],
        ['/10+Garden', '/-/md/10+Garden.md']
    ])('%s has its Markdown form at %s, and back', (page, markdown) => {
        expect(pageMarkdownPath(page)).toBe(markdown)
        expect(pageOfMarkdownPath(markdown)).toBe(page)
    })

    test('refuses a path that is no path of a page', () => {
        expect(() => pageMarkdownPath('10+Garden')).toThrow('not the path of a page')
    })
})
