import { describe, expect, test } from 'bun:test'
import { inShortOf, listedDescriptionOf, partOfFrom, type MapOfContent } from './note-lead.ts'

// The lead of a note page, under its title (issue 299, R213): "Part of"
// (PAGE-09) and "In short" (PAGE-08). Invented notes; the expected values are
// written by hand, from the rules of the issue.

/** A map of content of a set, with its title and the notes that its text links to. */
function map(vaultPath: string, title: string, links: readonly string[]): MapOfContent {
    return { vaultPath, title, links }
}

/** Links to invented notes that no test asks about. */
function others(count: number): string[] {
    return Array.from({ length: count }, (_, index) => `other/${String(index)}.md`)
}

describe('"Part of": the maps of content that hold a note (PAGE-09)', () => {
    const fern = { vaultPath: 'Fern.md', title: 'Fern' }

    test('names the smallest maps first, three at most', () => {
        const partOf = partOfFrom([
            map('Plants.md', 'Plants', ['Fern.md', ...others(9)]),
            map('Shade.md', 'Shade', ['Fern.md']),
            map('Garden.md', 'Garden', ['Fern.md', ...others(5)]),
            map('Forest.md', 'Forest', ['Fern.md', ...others(2)])
        ])

        expect(partOf(fern)).toEqual(['Shade.md', 'Forest.md', 'Garden.md'])
    })

    test('names the map with the title of the note first, in any letter case, also when it is the largest', () => {
        const partOf = partOfFrom([
            map('Shade.md', 'Shade', ['Fern.md']),
            map('Forest.md', 'Forest', ['Fern.md', ...others(1)]),
            map('Garden.md', 'Garden', ['Fern.md', ...others(2)]),
            map('Maps/Fern.md', 'FERN', ['Fern.md', ...others(40)])
        ])

        expect(partOf(fern)).toEqual(['Maps/Fern.md', 'Shade.md', 'Forest.md'])
    })

    test('counts a note that a map links to many times once', () => {
        const partOf = partOfFrom([
            map('Two.md', 'Two', ['Fern.md', 'Moss.md']),
            map('One.md', 'One', ['Fern.md', 'Fern.md', 'Fern.md'])
        ])

        expect(partOf(fern)).toEqual(['One.md', 'Two.md'])
    })

    test('orders maps of one size by the code points of their paths, in any order of the build', () => {
        const maps = ['b.md', 'é.md', 'Z.md', 'a.md'].map((path) => map(path, path, ['Fern.md']))

        expect(partOfFrom(maps)(fern)).toEqual(['Z.md', 'a.md', 'b.md'])
        expect(partOfFrom([...maps].reverse())(fern)).toEqual(['Z.md', 'a.md', 'b.md'])
    })

    test('a map can be a part of another map, never of itself', () => {
        const partOf = partOfFrom([
            map('Garden.md', 'Garden', ['Garden.md', 'Shade.md']),
            map('Shade.md', 'Shade', ['Fern.md'])
        ])

        expect(partOf({ vaultPath: 'Shade.md', title: 'Shade' })).toEqual(['Garden.md'])
        expect(partOf({ vaultPath: 'Garden.md', title: 'Garden' })).toEqual([])
    })

    test('a note on no map has none', () => {
        const partOf = partOfFrom([map('Garden.md', 'Garden', ['Moss.md'])])

        expect(partOf(fern)).toEqual([])
        expect(partOfFrom([])(fern)).toEqual([])
    })
})

describe('"In short": the description of a note (PAGE-08)', () => {
    /** What "In short" shows for a description, above a text. */
    function shown(description: unknown, ...paragraphs: string[]): string | undefined {
        return inShortOf(
            { description },
            paragraphs.map((text) => `<p>${text}</p>`).join(''),
            'Ferns of the village'
        )
    }

    test('shows the description as a reader sees it, with no markup', () => {
        expect(shown('How **ferns** grow, by [[Ada Quillfeather|Ada]].', 'A walk.')).toBe(
            'How ferns grow, by Ada.'
        )
    })

    test('a note with no description has none', () => {
        expect(inShortOf({}, '<p>A walk.</p>', 'Ferns')).toBeUndefined()
        expect(shown('  ', 'A walk.')).toBeUndefined()
        expect(shown(12, 'A walk.')).toBeUndefined()
        // Marks only: nothing to read.
        expect(shown('…', 'A walk.')).toBeUndefined()
    })

    test('shows a note with no text of its own', () => {
        expect(shown('How ferns grow.')).toBe('How ferns grow.')
    })

    test('keeps 300 characters whole, and cuts a longer one at a word end', () => {
        // 60 times "fern " is 300 characters, and its last space goes.
        const whole = `${'fern '.repeat(59)}ferns`
        expect(whole).toHaveLength(300)
        expect(shown(whole)).toBe(whole)

        const cut = shown(`${whole} and moss`) ?? ''
        // The end mark takes one of the 300: the last word that fits is number 59.
        expect(cut).toBe(`${'fern '.repeat(59).trim()}…`)
    })

    test('hides a description that the text holds word for word, far from its start too', () => {
        const text = ['Word. '.repeat(200), 'She said: “A fern <em>likes</em> the <b>shade</b>”!']

        expect(shown('a Fern likes, the shade.', ...text)).toBeUndefined()
        // The same words in another order are not word for word.
        expect(shown('The shade likes a fern.', ...text)).toBe('The shade likes a fern.')
    })

    test('hides a description that only repeats the title of the page', () => {
        expect(shown('**Ferns** of the village!')).toBeUndefined()
        expect(shown('ferns of the [[Village|village]].', 'A walk.')).toBeUndefined()
        // One more word says more than the title, and a part of it is not the title.
        expect(shown('Ferns of the old village')).toBe('Ferns of the old village')
        expect(shown('Ferns')).toBe('Ferns')
    })

    test('compares whole words: a part of a word is no word of the text', () => {
        expect(shown('An art', 'We can start.')).toBe('An art')
    })

    test('reads the two forms of an apostrophe as one', () => {
        expect(shown("The fern's shade", 'Under the fern’s shade.')).toBeUndefined()
    })

    test('hides a description with three quarters of its longer words in the start of the text', () => {
        // The longer words: ferns, grow, shade, soil. Three of the four are in the text.
        const text = 'In the shade, the best ferns of the village grow.'
        expect(shown('Ferns grow in shade and wet soil', text)).toBeUndefined()
        // Two of the four: it says more than the text.
        expect(shown('Ferns grow in sand and wet soil', text)).toBe(
            'Ferns grow in sand and wet soil'
        )
    })

    test('counts a longer word once, in any letter case', () => {
        // The longer words: ferns, moss, soil, sand. One of the four is in the text.
        const description = 'Ferns, ferns, FERNS, ferns: moss, soil or sand'
        expect(shown(description, 'About ferns.')).toBe(description)
    })

    test('reads the first 110 words only, without the headings', () => {
        const description = 'Ferns need shade'
        const words = (count: number): string => 'so '.repeat(count)
        expect(shown(description, `${words(107)} shade need ferns`)).toBeUndefined()
        // Word 111 is outside: two of the three longer words are in the start.
        expect(shown(description, `${words(108)} shade need ferns`)).toBe(description)
        expect(
            inShortOf({ description }, '<h2>Why ferns need more shade</h2><p>A walk.</p>', 'Ferns')
        ).toBe(description)
    })

    test('a description with no longer word hides only when the text holds it word for word', () => {
        expect(shown('A to do app', 'An app to do a lot.')).toBe('A to do app')
        expect(shown('A to do app', 'This is a to do app for me.')).toBeUndefined()
    })

    test('reads a text with no spaces: word for word, and by its words of two letters', () => {
        const text = '庭の土は毎年春に入れ替える。苔は日陰を好む。'
        // Word for word, in the middle of the text.
        expect(shown('苔は日陰を好む', text)).toBeUndefined()
        // Another order of words that the start of the text holds.
        expect(shown('毎年、日陰の庭', text)).toBeUndefined()
        expect(shown('種の図書館の歴史', text)).toBe('種の図書館の歴史')
        // The start of a long text is 110 words, not all of it.
        expect(shown('毎年、日陰の庭', '種を播く。'.repeat(60), text)).toBe('毎年、日陰の庭')
    })
})

describe('the description of a note in a list and in the search (issue 300)', () => {
    test('is the one that the note writes, with no markup', () => {
        expect(listedDescriptionOf({ description: 'How **ferns** grow.' }, 'Ferns')).toBe(
            'How ferns grow.'
        )
    })

    test('is none for a note that writes none, marks only, or the words of its title', () => {
        expect(listedDescriptionOf({}, 'Ferns')).toBeUndefined()
        expect(listedDescriptionOf({ description: '…' }, 'Ferns')).toBeUndefined()
        expect(listedDescriptionOf({ description: 'FERNS!' }, 'Ferns')).toBeUndefined()
    })

    test('keeps 120 characters whole, and cuts a longer one at a word end', () => {
        // 24 times "fern " is 120 characters, and its last space goes.
        const whole = `${'fern '.repeat(23)}ferns`
        expect(whole).toHaveLength(120)
        expect(listedDescriptionOf({ description: whole }, 'A')).toBe(whole)
        expect(listedDescriptionOf({ description: `${whole} grow` }, 'A')).toBe(
            `${'fern '.repeat(23).trim()}…`
        )
    })
})
