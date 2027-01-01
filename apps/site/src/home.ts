import { foldedForm } from '@dsebastien-website/resolver'
import type { ListedNote, NoteList } from './generated-pages.ts'
import { byTitle } from './lists.ts'
import { TYPE_FAMILIES, TYPE_FAMILY_LABELS, type TypeFamily, typeFamilyOf } from './type-labels.ts'

// The parts of the home page that the build computes (NAV-02, decision R62):
// the entry points by topic, the entry points by note type and the stats line.

/** A card of the "start here" block of the home page (R212). */
export interface StartHereNote {
    readonly path: string
    readonly title: string
    /** The note type of the note, as its badge says it. */
    readonly type?: string | undefined
    /** The `description` property that the author wrote, never a text that the build made. */
    readonly description?: string | undefined
}

/**
 * The "start here" notes of the home page (NAV-02, R212, issue 297), in the
 * order of the list of the author. A note that is not published is left out.
 */
export function startHereNotes(
    vaultPaths: readonly string[],
    noteOf: (vaultPath: string) => StartHereNote | undefined
): StartHereNote[] {
    return vaultPaths.flatMap((vaultPath) => noteOf(vaultPath) ?? [])
}

/** The most maps of content on the home page. */
export const TOPICS_ON_HOME = 12

/** The most notes of each recent list on the home page. */
export const RECENT_ON_HOME = 10

/** The note type of a map of content. */
export const MAPS_OF_CONTENT = 'maps-of-content'

/** A note with the number of published notes that link to it. */
export interface Linked {
    readonly note: ListedNote
    readonly backlinks: number
}

/**
 * The entry points by topic: the maps of content that most published notes
 * link to, then A to Z. A map that no published note links to is left out.
 */
export function topicsOf(notes: readonly Linked[]): Linked[] {
    const maps = notes.filter(
        (item) => item.note.type?.name === MAPS_OF_CONTENT && item.backlinks > 0
    )
    const order = new Map(
        byTitle(maps.map((item) => item.note)).map((note, index) => [note, index])
    )
    return [...maps]
        .sort(
            (one, two) =>
                two.backlinks - one.backlinks ||
                (order.get(one.note) ?? 0) - (order.get(two.note) ?? 0)
        )
        .slice(0, TOPICS_ON_HOME)
}

/** A card of the topics of the home page: a map of content (the automatic topics) or a tag that the author chose (R153). */
export interface HomeTopic {
    readonly kind: 'map' | 'tag'
    /** The title of the map, or the words of the tag (`wordsOfTopics()`), or the tag as its tag page names it (`#tag`). */
    readonly title: string
    /** The number of published notes that link to the map, or the number of notes of the tag page. */
    readonly count: number
    readonly path: string
}

/** A tag or the name of a map in one form: any letter case, and `_`, `-` or a space between its words. */
function topicWords(text: string): string {
    return foldedForm(text.replace(/[\s_-]+/gu, ' ').trim())
}

/**
 * The names of the maps of content by their words, for the tiles of the topics
 * (R219): a tag whose words are the name of a map shows that name
 * (`knowledge_management`: "Knowledge Management"). Two maps with one name
 * tell nothing, so neither is used.
 */
function wordsOfTopics(mapNames: readonly string[]): Map<string, string | undefined> {
    const names = new Map<string, string | undefined>()
    for (const name of mapNames) {
        const words = topicWords(name)
        names.set(words, names.has(words) ? undefined : name)
    }
    return names
}

/**
 * The topics of the home page. With the home topics of the configuration
 * (R153), the tags of the list in its order, each with the count and the
 * address of its tag page: its notes and the notes of its nested tags. A tag
 * is found in any letter case and Unicode form, as the address of its page,
 * and a tag with no published note (no tag page) is left out, with no
 * message. A tag shows in words when a published map of content has its name
 * (`mapNames`: the names of the maps without the affixes of their type,
 * R219), and still leads to its tag page. With no list, or when no tag of the
 * list has a published note, the automatic topics: the maps of content that
 * most notes link to.
 */
export function homeTopicsOf(
    tags: readonly string[],
    tagLists: readonly NoteList[],
    linked: readonly Linked[],
    mapNames: readonly string[] = []
): HomeTopic[] {
    const words = wordsOfTopics(mapNames)
    const pages = new Map(tagLists.map((list) => [list.key, list]))
    const chosen = tags.flatMap((tag): HomeTopic[] => {
        const list = pages.get(foldedForm(tag))
        const path = list?.pages[0]?.path
        return list === undefined || path === undefined
            ? []
            : [
                  {
                      kind: 'tag',
                      title: words.get(topicWords(tag)) ?? list.label,
                      count: list.count,
                      path
                  }
              ]
    })
    if (chosen.length > 0) return chosen
    return topicsOf(linked).map(({ note, backlinks }) => ({
        kind: 'map',
        title: note.title,
        count: backlinks,
        path: note.path
    }))
}

/** A chip of the note types of the home page: a type hub, or the list of the notes with no type. */
export interface TypeChip {
    /** The canonical name of the note type, or `other`. */
    readonly key: string
    readonly label: string
    readonly count: number
    readonly path: string
}

/** A family of note types on the home page, with its total of notes and its types. */
export interface TypeFamilyGroup {
    readonly family: TypeFamily
    readonly label: string
    readonly total: number
    readonly types: readonly TypeChip[]
}

/** The label of the chip of the notes with no type: what they lack, not their family. */
export const NO_TYPE = 'No type'

/**
 * The chip of a type hub or of the list of the notes with no type ("No type"),
 * a link to its first page: `undefined` for no list.
 */
export function typeChipOf(list: NoteList | undefined): TypeChip | undefined {
    const path = list?.pages[0]?.path
    if (list === undefined || path === undefined) return undefined
    const label = list.kind === 'other' ? NO_TYPE : list.label
    return { key: list.key, label, count: list.count, path }
}

/** The order of the families on the home page: my own work first, the other notes last (R152). */
const HOME_FAMILIES: readonly TypeFamily[] = [
    'work',
    ...TYPE_FAMILIES.filter((family) => family !== 'work')
]

/**
 * The entry points by note type (issue 199, R152): the type hubs grouped by
 * the families of the badges, my own work first. A type that no family names
 * and the list of the notes with no type go under the other notes. In each
 * family the types with the most notes come first, then A to Z. A family
 * with no type hub is left out.
 */
export function typeFamiliesOf(
    hubs: readonly TypeChip[],
    otherNotes?: TypeChip
): TypeFamilyGroup[] {
    const members = new Map<TypeFamily, TypeChip[]>()
    const add = (family: TypeFamily, chip: TypeChip): void => {
        members.set(family, [...(members.get(family) ?? []), chip])
    }
    for (const hub of hubs) add(typeFamilyOf(hub.key), hub)
    if (otherNotes !== undefined) add('others', otherNotes)
    return HOME_FAMILIES.flatMap((family) => {
        const chips = members.get(family) ?? []
        if (chips.length === 0) return []
        // A to Z first, then by count: the sort is stable, so a tie keeps A to Z.
        const types = byTitle(
            chips.map((chip) => ({ ...chip, title: chip.label, vaultPath: chip.key }))
        )
            .map(({ key, label, count, path }) => ({ key, label, count, path }))
            .sort((one, two) => two.count - one.count)
        return [
            {
                family,
                label: TYPE_FAMILY_LABELS[family],
                total: types.reduce((sum, chip) => sum + chip.count, 0),
                types
            }
        ]
    })
}

/** What the stats line counts. */
export interface SiteStats {
    readonly notes: number
    readonly types: number
    readonly tags: number
    /** The newest day of the two recent lists, or `undefined` when they are empty. */
    readonly lastUpdate: string | undefined
}

/** The newest of these days (`yyyy-mm-dd`), or `undefined` when none is given. */
export function newestDay(days: readonly (string | undefined)[]): string | undefined {
    return days
        .filter((day): day is string => day !== undefined && day !== '')
        .reduce<string | undefined>(
            (newest, day) => (newest === undefined || day > newest ? day : newest),
            undefined
        )
}

function counted(value: number, one: string, many: string): string {
    return `${value.toLocaleString('en')} ${value === 1 ? one : many}`
}

/** The stats line of the home page: `20,734 notes, 34 note types and 856 tags. Last update: 2031-05-02.` (no last update without one) */
export function statsLine(stats: SiteStats): string {
    const last = stats.lastUpdate === undefined ? '' : ` Last update: ${stats.lastUpdate}.`
    return `${counted(stats.notes, 'note', 'notes')}, ${counted(stats.types, 'note type', 'note types')} and ${counted(stats.tags, 'tag', 'tags')}.${last}`
}
