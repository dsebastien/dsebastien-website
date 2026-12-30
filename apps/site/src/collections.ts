import { foldedForm } from '@dsebastien-website/resolver'
import { compareEachCodePoint as compareCodePoints } from '../../plugin/src/publishing/order.ts'
import { textsOf, yearOf } from './descriptions.ts'
import { byTitle } from './lists.ts'
import { propertyDate } from './note-header.ts'
import { propertyLinksOf } from './properties.ts'
import { isShownProperty, type PropertyFilter } from './property-filter.ts'
import type { NextNote } from './related.ts'

// The collections of the site (issue 304, R214): the published notes of one
// note type with the same maker (the movies of a director, the quotes of a
// person). "Read next" of a note goes to the next note of its collection, and
// after the last one to the first one. A maker with one note makes none.
//
// The maker of a quote is a person note that its text links to. The maker of
// every other note comes from one property. A link to a published note and the
// plain name of that note are the same maker, in any letter case; a link to a
// note that is not published counts as the plain name of its target.
//
// The collections are made one time, in one pass over the notes and one sort
// of each collection. The order is the date, then the title (`byTitle()`),
// then the vault path, so two builds give the same notes.

/** How the notes of a note type make their collections. */
interface CollectionRule {
    /** The property of the makers; without it, the person notes that the text links to. */
    readonly key?: string
    /** The property of the date; without it, the titles give the order. */
    readonly date?: string
    /** The reason on the card, before the name of the maker. */
    readonly why: string
}

/**
 * The collections, by note type: the one place that names the properties that
 * they read. All of them are public (R214). The filter of the properties
 * applies to them too, so an allow list must hold them (business rule 14).
 */
const COLLECTIONS: ReadonlyMap<string, CollectionRule> = new Map([
    ['quotes', { why: 'Also from' }],
    ['movies', { key: 'directors', date: 'release_date', why: 'Same director:' }],
    ['board-games', { key: 'designers', date: 'release_date', why: 'Same designer:' }],
    ['video-games', { key: 'developers', date: 'release_date', why: 'Same developer:' }],
    ['anime', { key: 'studios', date: 'release_date', why: 'Same studio:' }],
    ['book-notes', { key: 'authors', date: 'published_on', why: 'Same author:' }]
])

/** The note type of a person note. */
const PERSONS = 'persons'

/** A published note, as the collections read it. */
export interface CollectionNote {
    readonly vaultPath: string
    /** The canonical name of its note type, when it has one. */
    readonly type: string | undefined
    /** Its title, as the card of "Read next" shows it. */
    readonly title: string
    /** The plain names that a property can write for it: its display title and its file name. */
    readonly names: readonly string[]
    readonly properties: Readonly<Record<string, unknown>>
    /** The vault path that each link path of the note leads to. */
    readonly links: ReadonlyMap<string, string>
    /** The vault paths of the published notes that its text links to, in the order of the text. */
    readonly textLinks: () => readonly string[]
}

/** A maker that a note names. */
interface Maker {
    /** The name, as a reader of the note sees it. */
    readonly shown: string
    /** The name that says who it is: the file name for a link. */
    readonly name: string
    /** The vault path of its published note, when the note links to one. */
    readonly path?: string
}

/** A note with its place in the order of a collection. */
interface Member {
    readonly vaultPath: string
    readonly title: string
    readonly date: string | undefined
}

/** A name as names are compared: with single spaces, in any letter case. */
function folded(name: string): string {
    return foldedForm(name.replace(/\s+/gu, ' ').trim())
}

/** The makers of a property, in its order: each link of an item, else its text. */
function makersOfProperty(
    value: unknown,
    links: ReadonlyMap<string, string>,
    published: ReadonlyMap<string, CollectionNote>
): Maker[] {
    return (Array.isArray(value) ? value : [value]).flatMap((item: unknown): Maker[] => {
        const linked = propertyLinksOf({ item })
        if (linked.length === 0) {
            return textsOf(item).map((text) => {
                const name = text.replace(/\s+/gu, ' ')
                return { shown: name, name }
            })
        }
        return linked.map(({ linkPath, text }) => {
            const target = published.get(links.get(linkPath) ?? '')
            const fileName = linkPath.split('/').at(-1) ?? linkPath
            // A link with no text of its own shows the title of its note, not its file name.
            const shown = text === linkPath ? (target?.title ?? fileName) : text
            return target === undefined
                ? { shown, name: fileName }
                : { shown, name: fileName, path: target.vaultPath }
        })
    })
}

/** The person notes that the text of a note links to, in the order of the text. */
function personsOfText(
    note: CollectionNote,
    published: ReadonlyMap<string, CollectionNote>
): Maker[] {
    return note.textLinks().flatMap((path) => {
        const target = published.get(path)
        return target?.type === PERSONS ? [{ shown: target.title, name: target.title, path }] : []
    })
}

/** A date as a text that sorts by time: the day, or the year alone, before the days of that year. */
function dateOf(value: unknown): string | undefined {
    return propertyDate(textsOf(value)[0])?.datetime ?? yearOf(value)
}

/** The members of a collection in their order: a note with no date comes after the others. */
function ordered(members: readonly Member[]): Member[] {
    // The sort is stable: the notes of one date keep the order of their titles.
    return byTitle(members).sort(
        (one, two) =>
            Number(one.date === undefined) - Number(two.date === undefined) ||
            compareCodePoints(one.date ?? '', two.date ?? '')
    )
}

/**
 * The next note of the collection of each published note, with its reason;
 * `undefined` for a note with no collection. A note with several makers goes
 * on with the first one, in the order of the note, who has two notes of its
 * type or more.
 *
 * @param isShown the filter of the properties (business rule 14)
 */
export function nextInCollectionFrom(
    notes: Iterable<CollectionNote>,
    isShown: PropertyFilter = isShownProperty
): (vaultPath: string) => NextNote | undefined {
    const published = new Map(Array.from(notes, (note) => [note.vaultPath, note]))
    // The note of each plain name: `undefined` when two notes have the name, as it can be each.
    const named = new Map<string, string | undefined>()
    const addNames = (note: CollectionNote | undefined): void => {
        for (const name of note?.names ?? []) {
            const known = folded(name)
            const other = named.has(known) && named.get(known) !== note?.vaultPath
            named.set(known, other ? undefined : note?.vaultPath)
        }
    }
    const valueOf = (note: CollectionNote, key: string | undefined): unknown =>
        key !== undefined && isShown(key) ? note.properties[key] : undefined
    const read: { note: CollectionNote; rule: CollectionRule; makers: Maker[] }[] = []
    for (const note of published.values()) {
        if (note.type === PERSONS) addNames(note)
        const rule = COLLECTIONS.get(note.type ?? '')
        if (rule === undefined) continue
        const makers =
            rule.key === undefined
                ? personsOfText(note, published)
                : makersOfProperty(valueOf(note, rule.key), note.links, published)
        for (const { path } of makers) addNames(published.get(path ?? ''))
        read.push({ note, rule, makers })
    }
    const idOf = (type: string | undefined, { name, path }: Maker): string => {
        const known = path ?? named.get(folded(name))
        return JSON.stringify([type, known === undefined ? 'name' : 'note', known ?? folded(name)])
    }
    const collections = new Map<string, Map<string, Member>>()
    for (const { note, rule, makers } of read) {
        const { vaultPath, title, type } = note
        const date = dateOf(valueOf(note, rule.date))
        for (const maker of makers) {
            const id = idOf(type, maker)
            const members = collections.get(id) ?? new Map<string, Member>()
            members.set(vaultPath, { vaultPath, title, date })
            collections.set(id, members)
        }
    }
    // The note after each note, in each collection.
    const after = new Map<string, ReadonlyMap<string, string>>()
    for (const [id, members] of collections) {
        if (members.size < 2) continue
        const paths = ordered([...members.values()]).map((member) => member.vaultPath)
        const next = paths.map(
            (path, index) => [path, paths[(index + 1) % paths.length] ?? path] as const
        )
        after.set(id, new Map(next))
    }
    const result = new Map<string, NextNote>()
    for (const { note, rule, makers } of read) {
        const maker = makers.find((one) => after.has(idOf(note.type, one)))
        if (maker === undefined) continue
        const vaultPath = after.get(idOf(note.type, maker))?.get(note.vaultPath)
        if (vaultPath === undefined) continue
        result.set(note.vaultPath, {
            vaultPath,
            signal: 'collection',
            why: `${rule.why} ${maker.shown}`
        })
    }
    return (vaultPath) => result.get(vaultPath)
}
