import {
    RECENT_PATH,
    tagLetterPath,
    TAGS_PATH,
    typeHubPath,
    TYPES_PATH
} from '@dsebastien-website/resolver'
import type { Crumb } from './breadcrumb.ts'
import { count, listPages, pageText, type ListedNote, type NoteList } from './generated-pages.ts'
import { byTitle, INDEXED_LIST_NOTES } from './lists.ts'
import { RECENT_ON_HOME } from './home.ts'
import { fullTitle } from './page-titles.ts'
import { SITE_NAME } from './site.ts'

// The parents of the list pages (issue 236, decisions of the author of
// 2026-12-10): the type index (`/-/types`), the tag index by first letter
// (`/-/tags`, then `/-/tags/letter/<letter>`) and the recent page
// (`/-/recent`). A type hub, a tag page and a recent list name their parent in
// their breadcrumb. These pages are HTML only (no Markdown form, issue 215), in the
// sitemaps when they are indexed, and each has a budget (`budgets.ts`).

/** A generated page of one address, with its texts. */
export interface IndexPage {
    readonly path: string
    readonly title: string
    readonly description: string
    /** False for a page that search engines must not index (IDX-22). */
    readonly indexed: boolean
}

/** The names of the parents, as their H1 and the breadcrumb name them. */
export const TYPES_NAME = 'Types'
export const TAGS_NAME = 'Tags'
export const RECENT_NAME = 'Recent'

/** The type index: every type hub, from A to Z, with its count. */
export interface TypeIndex extends IndexPage {
    readonly hubs: readonly NoteList[]
}

/** The key of the hub of the canvases: its path is `/-/types/canvas`. */
export const CANVAS_HUB_KEY = 'canvas'

/** The label of the hub of the canvases, its H1 and its card in the type index. */
export const CANVASES = 'Canvases'

/**
 * The hub of the canvases (decision of the author of 2026-12-10): every
 * published canvas with a page, from A to Z, as a type hub (the same list
 * page, paging and floor of 5 of IDX-22), at `/-/types/canvas`, counted as
 * canvases. `undefined` with no canvas. The build stops when a note type has
 * the canonical name `canvas`: its hub would take the path.
 */
export function canvasHubOf(
    canvases: readonly ListedNote[],
    typeHubs: readonly NoteList[]
): NoteList | undefined {
    if (canvases.length === 0) {
        return undefined
    }
    if (typeHubs.some((hub) => hub.key === CANVAS_HUB_KEY)) {
        throw new Error(
            `the note type "${CANVAS_HUB_KEY}" has the path of the hub of the canvases: rename the note type`
        )
    }
    const indexed = canvases.length >= INDEXED_LIST_NOTES
    const counted = `${count(canvases.length)} ${canvases.length === 1 ? 'canvas' : 'canvases'}`
    return {
        kind: 'type',
        key: CANVAS_HUB_KEY,
        label: CANVASES,
        count: canvases.length,
        countedAs: 'canvases',
        indexed,
        media: false,
        filters: [],
        pages: listPages(
            canvases,
            (page) => typeHubPath(CANVAS_HUB_KEY, page),
            CANVASES,
            (page, pages) =>
                `${CANVASES} of ${SITE_NAME}: ${counted} from A to Z${pageText(page, pages)}.`,
            { first: indexed, later: indexed }
        )
    }
}

/**
 * The type index (decision 1): the type hubs and the hub of the canvases, by
 * their labels. It is indexed, as a curated list, when one of its hubs is
 * indexed (IDX-22), as the library is.
 */
export function typeIndexOf(hubs: readonly NoteList[]): TypeIndex {
    const listed = byTitle(
        hubs
            .filter((hub) => hub.kind === 'type')
            .map((hub) => ({ hub, title: hub.label, vaultPath: hub.key }))
    ).map(({ hub }) => hub)
    const types = listed.filter((hub) => hub.key !== CANVAS_HUB_KEY).length
    const canvases = listed.length > types ? ' and the canvases' : ''
    return {
        path: TYPES_PATH,
        title: fullTitle(TYPES_NAME),
        description: `The ${count(types)} note ${types === 1 ? 'type' : 'types'}${canvases} of ${SITE_NAME} from A to Z, each with its number of notes.`,
        hubs: listed,
        indexed: listed.some((hub) => hub.indexed)
    }
}

/** The letters of the bar of the tag index, in order. */
const LETTERS = [...'abcdefghijklmnopqrstuvwxyz'.split(/(?=[a-z])/u), 'other']

/** A letter of the bar of the tag index. */
export interface TagLetter {
    /** `a` to `z`, or `other`. */
    readonly key: string
    /** What the bar shows: `A`, or `Other`. */
    readonly label: string
    /** The number of tags that start with it. */
    readonly count: number
    /** The page of its tags; none for a letter with no tag. */
    readonly path?: string
}

/** A tag in the tag index. */
export interface IndexedTag {
    /** The tag as most of its notes write it, with its `#`. */
    readonly label: string
    /** Page 1 of the tag. */
    readonly path: string
    /** The number of its notes. */
    readonly count: number
}

/** One page of the tag index: the tags of one letter. */
export interface TagIndexPage extends IndexPage {
    readonly letter: TagLetter
    readonly tags: readonly IndexedTag[]
}

/** The tag index: the bar of the letters and the page of each letter with tags. */
export interface TagIndex {
    readonly letters: readonly TagLetter[]
    /** The first one is `/-/tags`. */
    readonly pages: readonly TagIndexPage[]
}

/**
 * The letter of a tag in the tag index: the first letter of its folded form
 * without its accents, `a` to `z`, or `other` for a digit, a sign or a
 * letter of another script.
 */
export function letterOfTag(tag: string): string {
    const first = tag.normalize('NFD').replace(/\p{M}/gu, '').charAt(0).toLowerCase()
    return /^[a-z]$/u.test(first) ? first : 'other'
}

/** What a reader reads for a letter: `B`, or the words of the other signs. */
function startsWith(key: string, one: boolean): string {
    const verb = one ? 'starts' : 'start'
    return key === 'other'
        ? `${verb} with a digit, a sign or another script`
        : `${verb} with ${key.toUpperCase()}`
}

function tags(value: number): string {
    return `${count(value)} ${value === 1 ? 'tag' : 'tags'}`
}

/**
 * The tag index (decision 2): every tag of the site, nested ones too, by the
 * first letter of its folded form. `/-/tags` shows the bar and the tags of
 * the first letter with tags; each other letter with tags has its page. A
 * page is indexed when one of its tags is indexed (IDX-22).
 */
export function tagIndexOf(lists: readonly NoteList[]): TagIndex {
    const byLetter = new Map<string, NoteList[]>()
    for (const list of lists) {
        if (list.kind !== 'tag') continue
        const letter = letterOfTag(list.key)
        byLetter.set(letter, [...(byLetter.get(letter) ?? []), list])
    }
    const filled = LETTERS.filter((letter) => byLetter.has(letter))
    const pathOf = (letter: string): string =>
        letter === (filled[0] ?? 'a') ? TAGS_PATH : tagLetterPath(letter)
    const letters: TagLetter[] = LETTERS.map((key) => {
        const listed = byLetter.get(key)?.length ?? 0
        return {
            key,
            label: key === 'other' ? 'Other' : key.toUpperCase(),
            count: listed,
            ...(listed === 0 ? {} : { path: pathOf(key) })
        }
    })
    const total = [...byLetter.values()].reduce((sum, listed) => sum + listed.length, 0)
    const shown = filled.length === 0 ? ['a'] : filled
    const pages = shown.map((key, index): TagIndexPage => {
        const listed = byLetter.get(key) ?? []
        const letter = letters.find((item) => item.key === key) ?? { key, label: '', count: 0 }
        const ordered = byTitle(
            listed.map((list) => ({ list, title: list.label.slice(1), vaultPath: list.key }))
        )
        const own = `${tags(listed.length)} of ${SITE_NAME} that ${startsWith(key, listed.length === 1)}`
        return {
            letter,
            path: index === 0 ? TAGS_PATH : tagLetterPath(key),
            title: fullTitle(index === 0 ? TAGS_NAME : `${TAGS_NAME}: ${letter.label}`),
            description:
                index === 0
                    ? total === 0
                        ? `The tags of ${SITE_NAME} by first letter: no tag yet.`
                        : `The ${tags(total)} of ${SITE_NAME} by first letter, each with its number of notes: the ${tags(listed.length)} that ${startsWith(key, listed.length === 1)}.`
                    : `The ${own}, each with its number of notes.`,
            tags: ordered.map(({ list }) => ({
                label: list.label,
                path: list.pages[0]?.path ?? TAGS_PATH,
                count: list.count
            })),
            indexed: listed.some((list) => list.indexed)
        }
    })
    return { letters, pages }
}

/**
 * Stops the build when a tag would take the path of a page of the tag index
 * (`/-/tags/letter/<letter>`), as `refuseTagsThatTakePagePaths()` does for
 * the pages of a tag.
 */
export function refuseTagsThatTakeLetterPaths(tags: Iterable<string>): void {
    for (const tag of tags) {
        if (/^letter\/(?:[a-z]|other)$/u.test(tag)) {
            throw new Error(
                `the tag "${tag}" has the path of a page of the tag index: rename the tag`
            )
        }
    }
}

/** A recent list on the recent page: its newest notes and the link to the whole list. */
export interface RecentPart {
    /** `added` or `updated`. */
    readonly key: string
    readonly label: string
    /** Page 1 of the whole list. */
    readonly path: string
    readonly notes: readonly ListedNote[]
}

/** The recent page. */
export interface RecentIndex extends IndexPage {
    readonly lists: readonly RecentPart[]
}

/**
 * The recent page (decision 3): the 10 notes most recently added and the 10
 * most recently updated, each list with a link to the whole list. It is
 * indexed when a list has a note, as page 1 of the lists is (IDX-22).
 */
export function recentIndexOf(lists: readonly NoteList[]): RecentIndex {
    const parts = ['added', 'updated'].flatMap((key): RecentPart[] => {
        const list = lists.find((item) => item.kind === 'recent' && item.key === key)
        const first = list?.pages[0]
        return list === undefined || first === undefined
            ? []
            : [
                  {
                      key,
                      label: list.label,
                      path: first.path,
                      notes: first.notes.slice(0, RECENT_ON_HOME)
                  }
              ]
    })
    const added = parts.find((part) => part.key === 'added')?.notes.length ?? 0
    const updated = parts.find((part) => part.key === 'updated')?.notes.length ?? 0
    return {
        path: RECENT_PATH,
        title: fullTitle(RECENT_NAME),
        description:
            added + updated === 0
                ? `The notes of ${SITE_NAME} most recently added and updated: no note yet.`
                : `The ${count(added)} ${added === 1 ? 'note' : 'notes'} of ${SITE_NAME} most recently added and the ${count(updated)} most recently updated, with a link to each whole list.`,
        lists: parts,
        indexed: parts.some((part) => part.notes.length > 0)
    }
}

/**
 * The parent of a list in its breadcrumb (decision 4): the type index for a
 * type hub, the tag index for a tag page, the recent page for a recent list.
 * The notes with no type have none: Home is their parent.
 */
export function listParentOf(list: Pick<NoteList, 'kind'>): Crumb | undefined {
    switch (list.kind) {
        case 'type':
            return { name: TYPES_NAME, path: TYPES_PATH }
        case 'tag':
            return { name: TAGS_NAME, path: TAGS_PATH }
        case 'recent':
            return { name: RECENT_NAME, path: RECENT_PATH }
        case 'other':
            return undefined
    }
}
