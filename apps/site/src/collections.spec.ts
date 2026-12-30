import { describe, expect, test } from 'bun:test'
import { nextInCollectionFrom, type CollectionNote } from './collections.ts'

// The next note of a collection (issue 304, R214), with small invented sets of
// notes. The expected notes come from the rules, worked out by hand.

/** A published note: its type, its properties, and its links by the link path that it writes. */
function note(
    vaultPath: string,
    type: string | undefined,
    properties: Readonly<Record<string, unknown>> = {},
    links: Readonly<Record<string, string>> = {}
): CollectionNote {
    const title = vaultPath.replace(/^.*\//u, '').replace(/\.md$/u, '')
    return {
        vaultPath,
        type,
        title,
        names: [title],
        properties,
        links: new Map(Object.entries(links)),
        textLinks: () => Object.values(links)
    }
}

const movie = (name: string, properties: Readonly<Record<string, unknown>>): CollectionNote =>
    note(`${name}.md`, 'movies', properties)

/** The next note of a note and its reason, as `path: why`; `undefined` when it has none. */
function nextOf(notes: readonly CollectionNote[], vaultPath: string): string | undefined {
    const next = nextInCollectionFrom(notes)(vaultPath)
    return next === undefined ? undefined : `${next.vaultPath}: ${next.why}`
}

/** The notes that a reader opens from a note, one "Read next" after the other, by their names. */
function walk(notes: readonly CollectionNote[], from: string, steps: number): string[] {
    const nextFrom = nextInCollectionFrom(notes)
    const names: string[] = []
    let at = `${from}.md`
    for (let step = 0; step < steps; step += 1) {
        at = nextFrom(at)?.vaultPath ?? 'none'
        names.push(at.replace(/\.md$/u, ''))
    }
    return names
}

describe('the next note of a collection (R214)', () => {
    test('is the next movie of the same director by the release date, and the first one after the last', () => {
        const by = { directors: ['Ada Quillfeather'] }
        const notes = [
            movie('Harvest', { ...by, release_date: '2021-05-21' }),
            movie('Lantern', { ...by, release_date: '2019-10-04' }),
            movie('Orchard', { ...by, release_date: '2020-01-31' })
        ]
        expect(nextOf(notes, 'Lantern.md')).toBe('Orchard.md: Same director: Ada Quillfeather')
        expect(walk(notes, 'Lantern', 3)).toEqual(['Orchard', 'Harvest', 'Lantern'])
        expect(nextInCollectionFrom(notes)('Lantern.md')?.signal).toBe('collection')
    })

    test('each note type reads its own property and has its own reason', () => {
        const pairOf = (type: string, key: string): (string | undefined)[] => {
            const by = { [key]: ['Bram Thistledown'] }
            const pair = [note('1.md', type, by), note('2.md', type, by)]
            return pair.map(({ vaultPath }) => nextOf(pair, vaultPath))
        }
        expect(pairOf('movies', 'directors')).toEqual([
            '2.md: Same director: Bram Thistledown',
            '1.md: Same director: Bram Thistledown'
        ])
        expect(pairOf('board-games', 'designers')[0]).toBe('2.md: Same designer: Bram Thistledown')
        expect(pairOf('video-games', 'developers')[0]).toBe(
            '2.md: Same developer: Bram Thistledown'
        )
        expect(pairOf('anime', 'studios')[0]).toBe('2.md: Same studio: Bram Thistledown')
        expect(pairOf('book-notes', 'authors')[0]).toBe('2.md: Same author: Bram Thistledown')
        // Another property of the same note types, and a note type with no collection.
        for (const [type, key] of [
            ['movies', 'authors'],
            ['board-games', 'publishers'],
            ['tv-shows', 'creators'],
            ['tv-shows', 'directors'],
            ['own-quotes', 'authors'],
            ['quotes', 'authors']
        ] as const) {
            expect(pairOf(type, key), `${type}, ${key}`).toEqual([undefined, undefined])
        }
        expect(nextOf([note('1.md', undefined, { directors: ['Bram'] })], '1.md')).toBeUndefined()
    })

    test('a maker with one note gives nothing, also when the note names the maker two times', () => {
        const notes = [
            movie('Harvest', { directors: ['Ada Quillfeather', 'ada quillfeather'] }),
            movie('Lantern', { directors: ['Bram Thistledown'] }),
            // The same maker in another note type is another collection.
            note('Orchard.md', 'board-games', { designers: ['Bram Thistledown'] })
        ]
        for (const { vaultPath } of notes) expect(nextOf(notes, vaultPath)).toBeUndefined()
        expect(nextInCollectionFrom(notes)('gone.md')).toBeUndefined()
    })

    test('a note with several makers goes on with the first one who has two notes or more', () => {
        const notes = [
            movie('A', { directors: ['Cleo Marsh', 'Ada Quillfeather', 'Bram Thistledown'] }),
            movie('B', { directors: ['Bram Thistledown'] }),
            movie('C', { directors: ['Ada Quillfeather'] })
        ]
        expect(nextOf(notes, 'A.md')).toBe('C.md: Same director: Ada Quillfeather')
        // A is a note of the collection of each of its makers.
        expect(nextOf(notes, 'B.md')).toBe('A.md: Same director: Bram Thistledown')
        expect(nextOf(notes, 'C.md')).toBe('A.md: Same director: Ada Quillfeather')
    })

    test('the order: the date, then the title, then the vault path, and a note with no date last', () => {
        const by = { directors: 'Ada Quillfeather' }
        const notes = [
            movie('No date B', by),
            movie('No date A', { ...by, release_date: '' }),
            movie('Part 10', { ...by, release_date: '2020-01-01' }),
            movie('Part 2', { ...by, release_date: '2020-01-01' }),
            // A year alone, as a number too, comes before the days of the year.
            movie('Year', { ...by, release_date: 2020 }),
            movie('Early', { ...by, release_date: '2019-12-31T10:00' }),
            { ...movie('z/Same', { ...by, release_date: '2021-3-4' }), title: 'Same' },
            { ...movie('y/Same', { ...by, release_date: '2021-03-04' }), title: 'Same' }
        ]
        const order = ['Early', 'Year', 'Part 2', 'Part 10', 'y/Same', 'z/Same']
        const all = [...order, 'No date A', 'No date B']
        expect(walk(notes, 'No date B', all.length)).toEqual(all)
        expect(walk([...notes].reverse(), 'No date B', all.length)).toEqual(all)
    })

    test('a book goes by the date of its publication', () => {
        const book = (name: string, published: string, released: string): CollectionNote =>
            note(`${name}.md`, 'book-notes', {
                authors: ['Ada Quillfeather'],
                published_on: published,
                release_date: released
            })
        const notes = [
            book('A', '2003', '2001'),
            book('B', '2001', '2002'),
            book('C', '2002', '2003')
        ]
        expect(walk(notes, 'A', 3)).toEqual(['B', 'C', 'A'])
    })

    test('a link to a person note and the plain name are the same maker, in any letter case', () => {
        const ADA = 'People/Ada Quillfeather (Person).md'
        const person = {
            ...note(ADA, 'persons'),
            title: 'Ada Quillfeather',
            names: ['Ada Quillfeather', 'Quillfeather, Ada']
        }
        const book = (name: string, author: string): CollectionNote =>
            note(
                `${name}.md`,
                'book-notes',
                { authors: author },
                { 'Ada Quillfeather (Person)': ADA }
            )
        const notes = [
            book('A', '[[Ada Quillfeather (Person)|Ada Q.]]'),
            book('B', '[[Ada Quillfeather (Person)]]'),
            book('C', 'ADA  quillfeather'),
            book('D', 'Quillfeather, Ada'),
            book('E', 'Ada Quill'),
            person
        ]
        // The reason has the name that the note of the page writes, as a reader sees it.
        expect(nextOf(notes, 'A.md')).toBe('B.md: Same author: Ada Q.')
        expect(nextOf(notes, 'B.md')).toBe('C.md: Same author: Ada Quillfeather')
        expect(nextOf(notes, 'C.md')).toBe('D.md: Same author: ADA quillfeather')
        expect(nextOf(notes, 'D.md')).toBe('A.md: Same author: Quillfeather, Ada')
        expect(nextOf(notes, 'E.md')).toBeUndefined()
        // The same with a note of another type that a property links to.
        const studio = notes.map((one) => (one === person ? { ...person, type: 'companies' } : one))
        expect(walk(studio, 'A', 4)).toEqual(['B', 'C', 'D', 'A'])
    })

    test('a link to a note that is not published is the plain name of its note, with no address', () => {
        const notes = [
            movie('A', { directors: ['[[People/Bram Thistledown|Bram T.]]'] }),
            movie('B', { directors: ['Bram Thistledown'] }),
            movie('C', { directors: ['[[People/Bram Thistledown]] and [[Cleo Marsh]]'] }),
            movie('D', { directors: ['Cleo Marsh'] })
        ]
        expect(nextOf(notes, 'A.md')).toBe('B.md: Same director: Bram T.')
        expect(nextOf(notes, 'B.md')).toBe('C.md: Same director: Bram Thistledown')
        expect(nextOf(notes, 'C.md')).toBe('A.md: Same director: Bram Thistledown')
        expect(nextOf(notes, 'D.md')).toBe('C.md: Same director: Cleo Marsh')
    })

    test('two person notes with one name stay two makers', () => {
        const links = { 'a/Ada': 'a/Ada.md', 'b/Ada': 'b/Ada.md' }
        const people = ['a/Ada.md', 'b/Ada.md'].map((path) => note(path, 'persons'))
        const book = (name: string, author: string): CollectionNote =>
            note(`${name}.md`, 'book-notes', { authors: [author] }, links)
        const notes = [
            ...people,
            book('1', '[[a/Ada]]'),
            book('2', '[[b/Ada]]'),
            book('3', 'Ada'),
            book('4', '[[a/Ada]]')
        ]
        expect(nextOf(notes, '1.md')).toBe('4.md: Same author: Ada')
        // The plain name can be each of them, so it is neither.
        expect(nextOf(notes, '2.md')).toBeUndefined()
        expect(nextOf(notes, '3.md')).toBeUndefined()
    })

    test('an empty value makes no collection', () => {
        for (const directors of [
            undefined,
            null,
            '',
            '  ',
            [],
            [''],
            [null, ' '],
            {},
            [[]],
            '[[]]'
        ]) {
            const notes = [movie('A', { directors }), movie('B', { directors })]
            expect(nextOf(notes, 'A.md'), JSON.stringify(directors)).toBeUndefined()
        }
    })

    test('a quote goes on with the person that its text links to, by the titles', () => {
        const ADA = 'People/Ada.md'
        const BRAM = 'People/Bram.md'
        const GARDEN = 'Garden.md'
        const quote = (name: string, ...links: readonly string[]): CollectionNote => ({
            ...note(`${name}.md`, 'quotes', { release_date: name === 'C' ? '1990' : '2020' }),
            textLinks: () => links
        })
        const notes = [
            { ...note(ADA, 'persons'), title: 'Ada Quillfeather' },
            note(BRAM, 'persons'),
            note(GARDEN, 'permanent-notes'),
            // Bram has one quote only, and Garden is no person.
            quote('A', GARDEN, BRAM, ADA),
            quote('C', ADA),
            quote('B', GARDEN, ADA),
            quote('D', GARDEN)
        ]
        // A quote has no date: the property counts nothing.
        expect(walk(notes, 'A', 3)).toEqual(['B', 'C', 'A'])
        expect(nextOf(notes, 'A.md')).toBe('B.md: Also from Ada Quillfeather')
        expect(nextOf(notes, 'D.md')).toBeUndefined()
        // A quote of the author is no quote of this type.
        const own = notes.map((one) =>
            one.type === 'quotes' ? { ...one, type: 'own-quotes' } : one
        )
        expect(nextOf(own, 'A.md')).toBeUndefined()
    })

    test('only a property that the site shows makes a collection or an order', () => {
        const by = { directors: ['Ada Quillfeather'] }
        const notes = [
            movie('A', { ...by, release_date: '2021' }),
            movie('B', { ...by, release_date: '2023' }),
            movie('C', { ...by, release_date: '2022' })
        ]
        const nextWithout = (key: string): string | undefined =>
            nextInCollectionFrom(notes, (one) => one !== key)('A.md')?.vaultPath
        expect(nextWithout('directors')).toBeUndefined()
        expect(nextWithout('release_date')).toBe('B.md')
        expect(nextWithout('rating')).toBe('C.md')
    })
})
