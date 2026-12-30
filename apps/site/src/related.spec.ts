import { describe, expect, test } from 'bun:test'
import {
    RelatedNotes,
    RELATED_ON_PAGE,
    SHARED_LIMIT,
    STUB_WORDS,
    type NextNote,
    type RelatedSource
} from './related.ts'

// The related notes of a note page (PAGE-10, issue 13, R116), with small
// invented sets of notes. The expected lists come from the worked examples in
// the comments, not from the code.

/** A note of a set: its links, its tags and the words of its own text (enough by default). */
function note(
    vaultPath: string,
    links: readonly string[] = [],
    tags: readonly string[] = [],
    words = 100
): RelatedSource {
    return {
        vaultPath,
        links,
        tags: new Map(tags.map((tag) => [tag, tag])),
        writtenTags: new Set(tags),
        words,
        mayBeNext: true
    }
}

/** The related notes of a note, as `path: why` lines. */
function listOf(notes: readonly RelatedSource[], vaultPath: string): string[] {
    return new RelatedNotes(notes).of(vaultPath).map((item) => `${item.vaultPath}: ${item.why}`)
}

/** Notes with no link and no tag, so that the set has enough notes for the weights. */
function quiet(count: number): RelatedSource[] {
    return Array.from({ length: count }, (_, index) => note(`q/${String(index)}.md`))
}

describe('related notes of a note page (PAGE-10, R116)', () => {
    test('show 6 notes at most', () => {
        expect(RELATED_ON_PAGE).toBe(6)
    })

    test('the direct links: the notes that link here, that it links to, or both', () => {
        // a links to b and d; c and d link to a. d counts twice, so it comes
        // first; b and c tie and keep the order of their paths.
        const notes = [note('a.md', ['b.md', 'd.md']), note('b.md'), note('c.md', ['a.md'])]
        notes.push(note('d.md', ['a.md']))
        expect(listOf(notes, 'a.md')).toEqual([
            'd.md: Linked both ways',
            'b.md: Linked from here',
            'c.md: Links here'
        ])
    })

    test('a shared tag counts by its rarity, and a tag of every note counts nothing', () => {
        // Of 10 notes, #fern is on a and b (weight ln(10/2)), #moss on a, c
        // and d (ln(10/3)), #garden on all 10 (ln(10/10) = 0).
        const notes = [
            note('a.md', [], ['fern', 'moss', 'garden']),
            note('b.md', [], ['fern', 'garden']),
            note('c.md', [], ['moss', 'garden']),
            note('d.md', [], ['moss', 'garden']),
            ...quiet(6).map((item) => ({ ...item, tags: new Map([['garden', 'garden']]) }))
        ]
        expect(listOf(notes, 'a.md')).toEqual([
            'b.md: Same tag #fern',
            'c.md: Same tag #moss',
            'd.md: Same tag #moss'
        ])
    })

    test('the label names the rarest shared tag, as the note writes it', () => {
        // b shares #moss (3 notes) and #Fern/Royal (2 notes) with a: the label names the rarer one.
        const notes = [
            {
                ...note('a.md'),
                tags: new Map([
                    ['moss', 'moss'],
                    ['fern/royal', 'Fern/Royal']
                ]),
                writtenTags: new Set(['moss', 'fern/royal'])
            },
            note('b.md', [], ['moss', 'fern/royal']),
            note('c.md', [], ['moss']),
            ...quiet(5)
        ]
        expect(listOf(notes, 'a.md')[0]).toBe('b.md: Same tag #Fern/Royal')
    })

    test('a parent level counts, but only a tag that both notes write names the label', () => {
        // Of 10 notes, a writes #fern/royal, d too, b writes #fern/king and c
        // writes #fern: the level #fern is on a, b, c and d (ln(10/4)), and
        // #fern/royal on a and d (ln(10/2)). d comes first; b and c share only
        // #fern, which a does not write.
        const notes = [
            { ...note('a.md', [], ['fern', 'fern/royal']), writtenTags: new Set(['fern/royal']) },
            { ...note('b.md', [], ['fern', 'fern/king']), writtenTags: new Set(['fern/king']) },
            note('c.md', [], ['fern']),
            { ...note('d.md', [], ['fern', 'fern/royal']), writtenTags: new Set(['fern/royal']) },
            ...quiet(6)
        ]
        expect(listOf(notes, 'a.md')).toEqual([
            'd.md: Same tag #fern/royal',
            'b.md: Similar tags',
            'c.md: Similar tags'
        ])
    })

    test('a tag on more notes than the limit brings no related note', () => {
        const notes = Array.from({ length: SHARED_LIMIT + 1 }, (_, index) =>
            note(`n/${String(index).padStart(4, '0')}.md`, [], ['seeds'])
        )
        notes.push(...quiet(SHARED_LIMIT))
        expect(listOf(notes, 'n/0000.md')).toEqual([])
    })

    test('two notes that the same notes link to are related (co-citation)', () => {
        // c links to a and b only: for a, c links here and b is linked from the same note.
        const notes = [note('a.md'), note('b.md'), note('c.md', ['a.md', 'b.md']), ...quiet(5)]
        expect(listOf(notes, 'a.md')).toEqual([
            'c.md: Links here',
            'b.md: Linked from the same notes'
        ])
    })

    test('two notes that link to the same notes are related (its mirror)', () => {
        // a and e both link to t: for a, t is linked from here and e links to the same note.
        const notes = [note('a.md', ['t.md']), note('e.md', ['t.md']), note('t.md'), ...quiet(5)]
        expect(listOf(notes, 'a.md')).toEqual([
            't.md: Linked from here',
            'e.md: Links to the same notes'
        ])
    })

    test('a shared note counts by its rarity too: a note that links to many notes counts less', () => {
        // Of 18 notes, h links to a, b and 8 others (weight ln(18/10)); s links
        // to a and c only (ln(18/2)). For a, the two notes that link here come
        // first (they tie and keep the order of their paths), then c, then b
        // and the first 2 others of h, which tie with b.
        const others = Array.from({ length: 8 }, (_, index) => `o/${String(index)}.md`)
        const notes = [
            note('a.md'),
            note('b.md'),
            note('c.md'),
            note('h.md', ['a.md', 'b.md', ...others]),
            note('s.md', ['a.md', 'c.md']),
            ...others.map((path) => note(path)),
            ...quiet(5)
        ]
        expect(listOf(notes, 'a.md')).toEqual([
            'h.md: Links here',
            's.md: Links here',
            'c.md: Linked from the same notes',
            'b.md: Linked from the same notes',
            'o/0.md: Linked from the same notes',
            'o/1.md: Linked from the same notes'
        ])
    })

    test('a direct link gives the label, also when another signal weighs more', () => {
        // Of 10 notes, b links to a, and c, d and e link to a and b: b is
        // linked from the same notes 3 times (3 ln(10/2) = 4.83), more than its
        // direct link (1 + ln(10) = 3.30), but its label says that it links here.
        const notes = [
            note('a.md'),
            note('b.md', ['a.md']),
            ...['c.md', 'd.md', 'e.md'].map((path) => note(path, ['a.md', 'b.md'])),
            ...quiet(5)
        ]
        expect(listOf(notes, 'a.md')).toEqual([
            'b.md: Links here',
            'c.md: Links here',
            'd.md: Links here',
            'e.md: Links here'
        ])
    })

    test('a mix with a floor: one signal does not fill the list', () => {
        // a links to 7 notes and shares a rare tag with t. The 7 direct links
        // weigh more than the tag, but t keeps one place: the first 5 links by
        // their paths, then t.
        const linked = Array.from({ length: 7 }, (_, index) => `b/${String(index)}.md`)
        const notes = [
            note('a.md', linked, ['fern']),
            ...linked.map((path) => note(path)),
            note('t.md', [], ['fern']),
            ...quiet(5)
        ]
        expect(listOf(notes, 'a.md')).toEqual([
            'b/0.md: Linked from here',
            'b/1.md: Linked from here',
            'b/2.md: Linked from here',
            'b/3.md: Linked from here',
            'b/4.md: Linked from here',
            't.md: Same tag #fern'
        ])
    })

    test('the floor is per label: six notes that link here leave a place to a note linked from here', () => {
        // 7 notes link to a, and a links to x: all 8 weigh one direct link,
        // and the paths of the 7 come first, but x keeps one place.
        const linking = Array.from({ length: 7 }, (_, index) => `l/${String(index)}.md`)
        const notes = [
            note('a.md', ['x.md']),
            note('x.md'),
            ...linking.map((path) => note(path, ['a.md']))
        ]
        expect(listOf(notes, 'a.md')).toEqual([
            'l/0.md: Links here',
            'l/1.md: Links here',
            'l/2.md: Links here',
            'l/3.md: Links here',
            'l/4.md: Links here',
            'x.md: Linked from here'
        ])
    })

    test('a stub is never a related note, but its own page has related notes', () => {
        // b has fewer words of its own than the stub limit. On the page of b,
        // c is linked from the same note as b.
        const notes = [
            note('a.md', ['b.md', 'c.md']),
            note('b.md', [], [], STUB_WORDS - 1),
            note('c.md', [], [], STUB_WORDS)
        ]
        expect(listOf(notes, 'a.md')).toEqual(['c.md: Linked from here'])
        expect(listOf(notes, 'b.md')).toEqual([
            'a.md: Links here',
            'c.md: Linked from the same notes'
        ])
    })

    test('a note that is not published and the note itself are never related notes', () => {
        const notes = [note('a.md', ['a.md', 'gone.md', 'b.md']), note('b.md', ['a.md'])]
        expect(listOf(notes, 'a.md')).toEqual(['b.md: Linked both ways'])
        expect(() => new RelatedNotes(notes).of('gone.md')).toThrow('not published')
    })

    test('the same notes in another order give the same list', () => {
        const notes = [
            note('a.md', ['b.md'], ['fern']),
            note('b.md', [], ['fern']),
            note('c.md', ['a.md', 'b.md'], ['fern', 'moss']),
            note('d.md', ['b.md'], ['moss']),
            note('e.md', [], ['fern']),
            ...quiet(5)
        ]
        const first = listOf(notes, 'a.md')
        expect(first.length).toBeGreaterThan(2)
        expect(listOf([...notes].reverse(), 'a.md')).toEqual(first)
    })
})

// "Read next" and the list under it (issue 299, R213).
describe('"Read next" and the related notes of a page (R213)', () => {
    /** The page of `a.md`: "Read next", then the list, by their paths. `maps` are never next. */
    function pageOf(
        notes: readonly RelatedSource[],
        maps: readonly string[] = [],
        leftOut: readonly string[] = []
    ): { next: string | undefined; related: string[] } {
        const { next, related } = new RelatedNotes(
            notes.map((item) => ({ ...item, mayBeNext: !maps.includes(item.vaultPath) }))
        ).forPage('a.md', leftOut)
        return { next: next?.vaultPath, related: related.map((item) => item.vaultPath) }
    }

    /**
     * `a.md` with a link to each note of a list. The notes of `back` link to it
     * too, so they weigh two direct links; the others weigh one, and tie.
     */
    function linking(paths: readonly string[], back: readonly string[] = []): RelatedSource[] {
        return [
            note('a.md', paths),
            ...paths.map((path) => note(path, back.includes(path) ? ['a.md'] : [])),
            ...quiet(5)
        ]
    }

    const LINKED = Array.from({ length: 12 }, (_, index) => `b/${String(10 + index)}.md`)

    test('is the strongest related note, which leaves the list, and the next one takes its place', () => {
        expect(pageOf(linking(LINKED, ['b/13.md']))).toEqual({
            next: 'b/13.md',
            related: ['b/10.md', 'b/11.md', 'b/12.md', 'b/14.md', 'b/15.md', 'b/16.md']
        })
    })

    test('keeps the reason of the list', () => {
        const { next, related } = new RelatedNotes(linking(LINKED, ['b/13.md'])).forPage('a.md')

        expect(next).toEqual({
            vaultPath: 'b/13.md',
            signal: 'both-ways',
            why: 'Linked both ways'
        })
        expect(related.at(-1)).toEqual({
            vaultPath: 'b/16.md',
            signal: 'linked-from-here',
            why: 'Linked from here'
        })
    })

    test('there is none when two notes are the strongest: a path is no reason to read a note', () => {
        const list = ['b/11.md', 'b/14.md', 'b/10.md', 'b/12.md', 'b/13.md', 'b/15.md']
        expect(pageOf(linking(LINKED, ['b/11.md', 'b/14.md']))).toEqual({
            next: undefined,
            related: list
        })
        expect(pageOf(linking(LINKED))).toEqual({ next: undefined, related: LINKED.slice(0, 6) })
    })

    test('a map as strong as the note is no tie, and stays in the list', () => {
        const back = ['b/10.md', 'b/11.md', 'b/12.md']
        expect(pageOf(linking(LINKED, back), ['b/10.md', 'b/11.md'])).toEqual({
            next: 'b/12.md',
            related: ['b/10.md', 'b/11.md', 'b/13.md', 'b/14.md', 'b/15.md', 'b/16.md']
        })
    })

    test('the list leaves out the maps of "Part of", and the next strongest notes fill it', () => {
        const maps = ['b/10.md', 'b/11.md', 'b/13.md']
        expect(pageOf(linking(LINKED, ['b/12.md']), maps, maps)).toEqual({
            next: 'b/12.md',
            related: ['b/14.md', 'b/15.md', 'b/16.md', 'b/17.md', 'b/18.md', 'b/19.md']
        })
    })

    // Six maps link both ways and share #fern with a, the notes of `behind`
    // link both ways only, and t shares #moss only. The list is five of the
    // maps, and t by the floor of its label: no note of `behind` has a place.
    const MAPS = Array.from({ length: 6 }, (_, index) => `m/${String(index)}.md`)
    const behindMaps = (behind: readonly string[]): RelatedSource[] => [
        note('a.md', [...MAPS, ...behind], ['fern', 'moss']),
        ...MAPS.map((path) => note(path, ['a.md'], ['fern'])),
        ...behind.map((path) => note(path, ['a.md'])),
        note('t.md', [], ['moss']),
        ...quiet(5)
    ]

    test('is the strongest of all the notes, also when the six places hold a weaker one', () => {
        expect(
            new RelatedNotes(behindMaps(['x.md'])).of('a.md').map((one) => one.vaultPath)
        ).toEqual([...MAPS.slice(0, 5), 't.md'])
        expect(pageOf(behindMaps(['x.md']), MAPS)).toEqual({
            next: 'x.md',
            related: [...MAPS.slice(0, 5), 't.md']
        })
    })

    test('a tie counts among all the notes, also when none of them has a place', () => {
        expect(pageOf(behindMaps(['x.md', 'y.md']), MAPS)).toEqual({
            next: undefined,
            related: [...MAPS.slice(0, 5), 't.md']
        })
    })

    test('the same weights added in another order are a tie', () => {
        // Of 26 notes, c1 to c3 link to a and x, c4 to c6 to a and y, with 2,
        // 4 and 6 links, then 6, 4 and 2: x and y add the same three weights,
        // whose sums differ in their last bit.
        const cited = ['x', 'x', 'x', 'y', 'y', 'y'].map((name, index) => {
            const size = [2, 4, 6, 6, 4, 2][index] ?? 2
            const more = Array.from(
                { length: size - 2 },
                (_, at) => `o/${String(index)}-${String(at)}.md`
            )
            return { path: `c${String(index)}.md`, links: ['a.md', `${name}.md`, ...more], more }
        })
        const notes = [
            note('a.md'),
            note('x.md'),
            note('y.md'),
            ...cited.map(({ path, links }) => note(path, links)),
            ...cited.flatMap(({ more }) => more.map((path) => note(path))),
            ...quiet(5)
        ]
        const maps = cited.map(({ path }) => path)

        expect(pageOf(notes, maps).next).toBeUndefined()
        expect(pageOf(notes, [...maps, 'y.md']).next).toBe('x.md')
    })

    test('is never a stub', () => {
        const notes = [note('a.md', ['b.md', 'c.md']), note('b.md', ['a.md'], [], 0), note('c.md')]
        expect(pageOf(notes)).toEqual({ next: 'c.md', related: [] })
    })

    test('a list with nothing left is empty', () => {
        expect(pageOf(linking(['b.md']))).toEqual({ next: 'b.md', related: [] })
        expect(pageOf(linking(['b.md']), ['b.md'], ['b.md'])).toEqual({
            next: undefined,
            related: []
        })
        expect(pageOf([note('a.md'), ...quiet(5)])).toEqual({ next: undefined, related: [] })
    })

    test('a note that keeps its place by the floor stays, and the filled list goes by strength', () => {
        // a links to 7 notes and shares a tag with t, which keeps the last of
        // the 6 places. "Read next" takes b/0, which links back; b/5 weighs
        // more than t, so it fills the free place before t.
        const linked = Array.from({ length: 7 }, (_, index) => `b/${String(index)}.md`)
        const notes = [
            note('a.md', linked, ['fern']),
            ...linked.map((path) => note(path, path === 'b/0.md' ? ['a.md'] : [])),
            note('t.md', [], ['fern']),
            ...quiet(5)
        ]
        expect(pageOf(notes)).toEqual({
            next: 'b/0.md',
            related: ['b/1.md', 'b/2.md', 'b/3.md', 'b/4.md', 'b/5.md', 't.md']
        })
    })

    test('a page with nothing left out has the list as it was', () => {
        const related = new RelatedNotes(linking(LINKED))
        expect(related.forPage('a.md').related).toEqual(related.of('a.md'))
    })

    // Issue 304 (R214): the next note of a collection takes the place of the strongest one.
    const collected = (vaultPath: string): NextNote => ({
        vaultPath,
        signal: 'collection',
        why: 'Same director: Ada Quillfeather'
    })
    const withNext = (
        notes: readonly RelatedSource[],
        next: string,
        leftOut: readonly string[] = []
    ): { next: NextNote | undefined; related: string[] } => {
        const page = new RelatedNotes(notes).forPage('a.md', leftOut, collected(next))
        return { next: page.next, related: page.related.map((item) => item.vaultPath) }
    }

    test('the next note of a collection comes first, and the strongest note goes back to the list', () => {
        const notes = linking(LINKED, ['b/13.md'])
        // Without a collection, b/13 is "Read next".
        expect(pageOf(notes).next).toBe('b/13.md')
        // The next note is no related note, as a stub is none: nothing leaves the list.
        expect(withNext(notes, 'q/0.md')).toEqual({
            next: collected('q/0.md'),
            related: ['b/13.md', 'b/10.md', 'b/11.md', 'b/12.md', 'b/14.md', 'b/15.md']
        })
    })

    test('the list never repeats the next note of a collection, nor a map of "Part of"', () => {
        const notes = linking(LINKED, ['b/13.md'])
        expect(withNext(notes, 'b/11.md', ['b/10.md', 'b/12.md', 'b/14.md'])).toEqual({
            next: collected('b/11.md'),
            related: ['b/13.md', 'b/15.md', 'b/16.md', 'b/17.md', 'b/18.md', 'b/19.md']
        })
        expect(withNext(notes, 'b/13.md').related).toEqual(pageOf(notes).related)
    })

    test('a note with no related note still has the next one of its collection', () => {
        expect(withNext([note('a.md'), ...quiet(5)], 'q/3.md')).toEqual({
            next: collected('q/3.md'),
            related: []
        })
    })
})
