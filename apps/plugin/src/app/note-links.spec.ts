import { describe, expect, test } from 'bun:test'
import { changedLists } from '../publishing/changed-lists.ts'
import { obsidianLinks } from './note-links.ts'
import type { LinkCache } from './note-links.ts'

// The links of Obsidian for the refresh after a run (decision R131, issue
// 186): a stand-in of the metadata cache, which resolves a link by the base
// name of a file.

const SEEDS = 'Beds/Seed library.md'
const WRITTEN = 'Notes/Tomato sowing.md'
const LIST = {
    path: 'Lists/Seed notes.md',
    text: '<!-- QueryToSerialize: LIST FROM #garden AND [[Seed library]] WHERE public_note -->\n'
}
const FILES = [SEEDS, WRITTEN, LIST.path]

type Metadata = NonNullable<ReturnType<LinkCache['getCache']>>

/** A metadata cache in which the written note has these links, and no resolved link. */
function cacheWith(metadata: Metadata, resolved: Record<string, number> = {}): LinkCache {
    return {
        resolvedLinks: { [WRITTEN]: resolved },
        getFirstLinkpathDest: (linkpath) => {
            const path = FILES.find((file) => file.endsWith(`/${linkpath}.md`))
            return path === undefined ? null : { path }
        },
        getCache: (path) => (FILES.includes(path) ? (path === WRITTEN ? metadata : {}) : null)
    }
}

const same = (path: string): string => path

/** The tags of every note of the stand-in: the tag of the query of `LIST`. */
const gardenTags = (): string[] => ['#garden']

describe('the links of Obsidian for the refresh after a run (R131)', () => {
    test('a note is asked when a written note links to the named note through a property', () => {
        const links = obsidianLinks(
            cacheWith({ frontmatterLinks: [{ link: 'Seed library' }] }),
            same,
            gardenTags
        )
        expect(changedLists([LIST], [WRITTEN], links).asked).toEqual([LIST.path])
    })

    test('a note is asked when a written note embeds the named note', () => {
        const links = obsidianLinks(
            cacheWith({ embeds: [{ link: 'Seed library#Sowing' }] }),
            same,
            gardenTags
        )
        expect(changedLists([LIST], [WRITTEN], links).asked).toEqual([LIST.path])
    })

    test('a note is asked when a written note links to the named note with an alias', () => {
        // The cache holds the link text without its alias (`[[Seed library|seeds]]`).
        const links = obsidianLinks(
            cacheWith({ links: [{ link: 'Seed library' }] }),
            same,
            gardenTags
        )
        expect(changedLists([LIST], [WRITTEN], links).asked).toEqual([LIST.path])
    })

    test('the resolved links of Obsidian count too', () => {
        const links = obsidianLinks(cacheWith({}, { [SEEDS]: 1 }), same, gardenTags)
        expect(changedLists([LIST], [WRITTEN], links).asked).toEqual([LIST.path])
    })

    test('a written note that links elsewhere leaves the note out', () => {
        const links = obsidianLinks(
            cacheWith({ links: [{ link: 'Tomato sowing' }] }),
            same,
            gardenTags
        )
        expect(changedLists([LIST], [WRITTEN], links)).toEqual({ asked: [], leftOut: [LIST.path] })
    })

    test('a note that Obsidian does not know, or a twin, asks the note', () => {
        expect(
            changedLists([LIST], ['Notes/Gone.md'], obsidianLinks(cacheWith({}), same, gardenTags))
                .asked
        ).toEqual([LIST.path])
        const twin = (path: string): string | undefined => (path === WRITTEN ? undefined : path)
        expect(
            changedLists([LIST], [WRITTEN], obsidianLinks(cacheWith({}), twin, gardenTags)).asked
        ).toEqual([LIST.path])
        const holder = (path: string): string | undefined => (path === LIST.path ? undefined : path)
        expect(
            changedLists([LIST], [WRITTEN], obsidianLinks(cacheWith({}), holder, gardenTags)).asked
        ).toEqual([LIST.path])
    })

    test('the paths go to Obsidian by their Obsidian path', () => {
        const asked: string[] = []
        const cache = cacheWith({})
        const links = obsidianLinks(
            {
                ...cache,
                getCache: (path) => {
                    asked.push(path)
                    return cache.getCache(path)
                }
            },
            (path) => (path === 'Notes/Tomato sowing.md' ? WRITTEN : path),
            gardenTags
        )
        expect(links.linksOf('Notes/Tomato sowing.md')).toEqual(new Set())
        expect(asked).toEqual([WRITTEN])
    })
})

describe('the tags of Obsidian for the refresh after a run (R131, issue 186)', () => {
    test('the tags of a written note come from its metadata, and a note with none known asks every note', () => {
        const tagged = obsidianLinks(cacheWith({}), same, () => ['#Garden/Beds'])
        expect(tagged.tagsOf(WRITTEN)).toEqual(new Set(['#Garden/Beds']))
        expect(tagged.tagsOf('Notes/Gone.md')).toBeUndefined()
        const unknown = obsidianLinks(cacheWith({}), same, () => null)
        expect(unknown.tagsOf(WRITTEN)).toBeUndefined()
        expect(changedLists([LIST], [WRITTEN], unknown).asked).toEqual([LIST.path])
        const twin = obsidianLinks(
            cacheWith({}),
            () => undefined,
            () => ['#garden']
        )
        expect(twin.tagsOf(WRITTEN)).toBeUndefined()
    })

    test('the properties tags and tag, in any letter case, count as Dataview reads them', () => {
        const TAGGED = {
            path: 'Lists/Kind notes.md',
            text: '<!-- QueryToSerialize: LIST FROM #kind/thing WHERE public_note -->\n'
        }
        for (const frontmatter of [
            { Tags: 'kind/thing, other' },
            { tags: 'other kind/thing' },
            { TAG: ['#kind/thing/deep'] },
            { tags: [['kind/Thing']] }
        ]) {
            const links = obsidianLinks(cacheWith({ frontmatter }), same, () => [])
            expect(changedLists([TAGGED], [WRITTEN], links).asked).toEqual([TAGGED.path])
        }
        for (const frontmatter of [{ tags: 'kinds, other' }, { category: 'kind/thing' }, {}]) {
            const links = obsidianLinks(cacheWith({ frontmatter }), same, () => [])
            expect(changedLists([TAGGED], [WRITTEN], links).leftOut).toEqual([TAGGED.path])
        }
    })

    test('a link in a property value at any depth counts, as Dataview reads it', () => {
        for (const frontmatter of [
            { up: '[[Seed library]]' },
            { up: { deep: ['[[Seed library|seeds]]'] } },
            { up: ['x', '[[Seed library#Sowing]]'] }
        ]) {
            const links = obsidianLinks(cacheWith({ frontmatter }), same, gardenTags)
            expect(changedLists([LIST], [WRITTEN], links).asked).toEqual([LIST.path])
        }
        for (const frontmatter of [{ up: '[[Nowhere]]' }, { up: 'Seed library' }, { up: 3 }]) {
            const links = obsidianLinks(cacheWith({ frontmatter }), same, gardenTags)
            expect(changedLists([LIST], [WRITTEN], links).leftOut).toEqual([LIST.path])
        }
    })

    test('a written note that links to the named note but lacks the tag leaves the note out', () => {
        const links = obsidianLinks(cacheWith({ links: [{ link: 'Seed library' }] }), same, () => [
            '#orchard'
        ])
        expect(changedLists([LIST], [WRITTEN], links)).toEqual({ asked: [], leftOut: [LIST.path] })
    })
})
