import { describe, expect, test } from 'bun:test'
import { changedLists, queryShape } from './changed-lists.ts'
import type { NoteLinks } from './changed-lists.ts'

// The refresh after a run asks only the notes whose list can change
// (decision R131, issue 186): rule 11 of "The frozen lists of a note".

/** The line of a block query of the serializer. */
const block = (query: string): string => `<!-- QueryToSerialize: ${query} -->`

/** A safe line: the link targets and the plain tags of its `FROM`. */
const narrowed = (links: string[], tags: string[] = []): ReturnType<typeof queryShape> => ({
    kind: 'narrowed',
    links,
    tags
})
const ASK = { kind: 'ask' } as const

describe('the safe shape of a query (R131)', () => {
    test('a conjunction of tags and a link at the top level of FROM', () => {
        expect(
            queryShape(
                block(
                    'LIST FROM #garden AND [[Seed library]] WHERE public_note = true SORT file.name ASC'
                )
            )
        ).toEqual(narrowed(['Seed library'], ['#garden']))
        expect(queryShape(block('LIST FROM #garden AND #herbs AND [[Seed library]]'))).toEqual(
            narrowed(['Seed library'], ['#garden', '#herbs'])
        )
    })

    test('the terms in any order, the keywords in any letter case', () => {
        expect(
            queryShape(
                block('list from [[Seed library]] and #garden where public_note sort file.name asc')
            )
        ).toEqual(narrowed(['Seed library'], ['#garden']))
        expect(
            queryShape(
                block('List From #a/b And [[Seed library]] aNd #c-d Where public_note Limit 10')
            )
        ).toEqual(narrowed(['Seed library'], ['#a/b', '#c-d']))
    })

    test('a lone link, several links, TABLE and TASK, the other marker, a quote', () => {
        expect(queryShape(block('LIST FROM [[Seed library]] WHERE public_note'))).toEqual(
            narrowed(['Seed library'])
        )
        expect(
            queryShape(block('LIST FROM [[Seed library]] AND [[Frost dates]] WHERE public_note'))
        ).toEqual(narrowed(['Seed library', 'Frost dates']))
        expect(
            queryShape(
                block(
                    'TABLE WITHOUT ID file.link AS "Note", rating FROM #a AND [[Seed library]] WHERE public_note'
                )
            )
        ).toEqual(narrowed(['Seed library'], ['#a']))
        expect(
            queryShape(block('TASK FROM #a AND [[Seed library]] WHERE !completed AND public_note'))
        ).toEqual(narrowed(['Seed library'], ['#a']))
        expect(
            queryShape(
                '> <!-- dataview-serializer-query: LIST FROM #a AND [[Beds/Seed library]] WHERE public_note -->'
            )
        ).toEqual(narrowed(['Beds/Seed library'], ['#a']))
        expect(
            queryShape(
                block('LIST FROM #a AND [[Seed library]] WHERE rating > 3.5 AND public_note')
            )
        ).toEqual(narrowed(['Seed library'], ['#a']))
    })

    test('OR at the top level, other groups and negated links are asked', () => {
        for (const query of [
            'LIST FROM #a OR [[Seed library]] WHERE public_note',
            'LIST FROM #a AND [[Seed library]] or #b WHERE public_note',
            'LIST FROM (#a AND [[Seed library]]) WHERE public_note',
            'LIST FROM #a AND ([[Seed library]] OR #b) WHERE public_note',
            'LIST FROM #a AND (#b OR !#c) WHERE public_note',
            'LIST FROM #a AND (#b OR "x") WHERE public_note',
            'LIST FROM #a AND (#b OR #c WHERE public_note',
            'LIST FROM #a AND ![[Seed library]] WHERE public_note',
            'LIST FROM #a AND -[[Seed library]] WHERE public_note',
            'LIST FROM #a AND ![[]] WHERE public_note',
            'LIST FROM !#a WHERE public_note',
            'LIST FROM -#a AND !#b WHERE public_note',
            'LIST FROM (#a OR #b) WHERE public_note',
            'LIST FROM (#a OR #b) AND (#c OR #d) WHERE public_note',
            'LIST FROM !!#a AND #b WHERE public_note',
            'LIST FROM ! #a AND #b WHERE public_note'
        ]) {
            expect(queryShape(block(query))).toEqual(ASK)
        }
    })

    test('a FROM with no plain tag and no link, a folder or outgoing is asked', () => {
        for (const query of [
            'LIST FROM "10 Garden" WHERE public_note',
            'LIST FROM "10 Garden" AND [[Seed library]] WHERE public_note',
            'LIST FROM outgoing([[Seed library]]) WHERE public_note',
            'LIST FROM #a AND outgoing([[Seed library]]) WHERE public_note',
            'LIST WHERE public_note',
            'LIST FROM WHERE public_note'
        ]) {
            expect(queryShape(block(query))).toEqual(ASK)
        }
    })

    test('a link with a heading, a block, an alias, the current note or an odd target is asked', () => {
        for (const link of [
            '[[Seed library#Sowing]]',
            '[[Seed library#^b1]]',
            '[[Seed library|seeds]]',
            '[[#]]',
            '[[ ]]',
            '[[ Seed library]]',
            '[[Seed [library]]',
            '[[Seed library]',
            '[Seed library]]'
        ]) {
            expect(queryShape(block(`LIST FROM #a AND ${link} WHERE public_note`))).toEqual(ASK)
        }
    })

    test('FLATTEN, GROUP BY, a second FROM and a read of another note are asked', () => {
        for (const query of [
            'LIST FROM #a AND [[Seed library]] FLATTEN file.tags AS t WHERE public_note',
            'LIST FROM #a AND [[Seed library]] WHERE public_note FLATTEN file.tags',
            'LIST FROM #a AND [[Seed library]] WHERE public_note GROUP BY file.folder',
            'LIST FROM #a AND [[Seed library]] WHERE public_note FROM #b',
            'LIST FROM #a AND [[Seed library]] WHERE up.public_note',
            'LIST FROM #a AND [[Seed library]] WHERE file.outlinks.public_note',
            'LIST FROM #a AND [[Seed library]] WHERE public_note AND this.public_note',
            'LIST FROM #a AND [[Seed library]] WHERE contains(file.outlinks, [[Frost dates]]) AND public_note',
            'LIST FROM #a AND [[Seed library]] WHERE link("Frost dates").public_note',
            'LIST FROM #a AND [[Seed library]] WHERE row["public_note"]',
            'TABLE up.public_note FROM #a AND [[Seed library]] WHERE public_note',
            'LIST FROM #a AND [[Seed library]] WHERE public_note SORT file.inlinks ASC'
        ]) {
            expect(queryShape(block(query))).toEqual(ASK)
        }
    })

    test('the real forms: the self link, slash tags, negated tags and groups (issue 186)', () => {
        expect(
            queryShape(
                block('LIST FROM #kind/thing AND [[]] WHERE public_note = true SORT file.name ASC')
            )
        ).toEqual(narrowed([''], ['#kind/thing']))
        expect(
            queryShape(
                block(
                    'LIST FROM #kind/thing AND !#kind/old AND -#draft WHERE public_note = true SORT file.name ASC'
                )
            )
        ).toEqual(narrowed([], ['#kind/thing']))
        expect(
            queryShape(
                block(
                    'LIST FROM #kind AND (#herbs OR #roots) WHERE public_note = true SORT file.name ASC'
                )
            )
        ).toEqual(narrowed([], ['#kind']))
        expect(
            queryShape(block('LIST FROM ( #herbs OR #roots ) AND #kind WHERE public_note'))
        ).toEqual(narrowed([], ['#kind']))
        expect(
            queryShape(block('LIST FROM #kind WHERE public_note = true SORT file.name ASC'))
        ).toEqual(narrowed([], ['#kind']))
        expect(queryShape(block('list from [[]] where public_note'))).toEqual(narrowed(['']))
    })

    test('a link inside a string of the WHERE part is no link of FROM', () => {
        expect(
            queryShape(block('LIST FROM "Notes" WHERE public_note AND x = "[[Seed library]]"'))
        ).toEqual(ASK)
        // A string literal reads no note, whatever it holds (point 3 of the fix of issue 186).
        expect(
            queryShape(block('LIST FROM #a AND [[Seed library]] WHERE x = "[[Frost dates]]"'))
        ).toEqual(narrowed(['Seed library'], ['#a']))
    })

    test('the real cover table: strings and a link or an embed whose result is not read further', () => {
        expect(
            queryShape(
                block(
                    'TABLE WITHOUT ID choice(local_poster, embed(link(local_poster, "60")), choice(poster, "![|60](<" + poster + ">)", "")) AS "Poster", file.link AS "Episode", state AS "State", rating AS "Rating" FROM #show/one AND [[]] SORT episode_number ASC'
                )
            )
        ).toEqual(narrowed([''], ['#show/one']))
        expect(
            queryShape(
                block(
                    'TABLE link(poster) AS "P", "a.b [c] (d) this meta(" AS "Q" FROM #a WHERE x = "y \\" z"'
                )
            )
        ).toEqual(narrowed([], ['#a']))
    })

    test('a read after a link or an embed, an odd string and the other calls stay asked', () => {
        for (const query of [
            'TABLE link(up).state FROM #a WHERE public_note',
            'TABLE link(up) .state FROM #a WHERE public_note',
            'TABLE embed(link(up))[0] FROM #a WHERE public_note',
            'TABLE link(up)["state"] FROM #a WHERE public_note',
            'TABLE elink("https://x", "y") FROM #a WHERE public_note',
            'TABLE meta(file.link).path FROM #a WHERE public_note',
            'TABLE outgoing(x) FROM #a WHERE public_note',
            'TABLE link(up FROM #a WHERE public_note',
            'TABLE "open FROM #a WHERE public_note',
            'TABLE x FROM #a WHERE public_note = "a" AND this.state',
            'TABLE x FROM #a WHERE "a" FLATTEN y',
            'TABLE x FROM #a WHERE public_note GROUP BY "x"',
            'TABLE x FROM #a WHERE y = "z" FROM #b'
        ]) {
            expect(queryShape(block(query))).toEqual(ASK)
        }
    })

    test('another kind of query, an inline marker or a JS marker is asked', () => {
        for (const line of [
            block('CALENDAR file.ctime FROM #a AND [[Seed library]] WHERE public_note'),
            block('#a AND [[Seed library]] WHERE public_note'),
            '<!-- IQ: =length(filter(pages(#a AND [[Seed library]]), (p) => p.public_note)) -->',
            '<!-- dataview-serializer-iq: =this.public_note -->',
            '<!-- DataviewJSToSerialize: dv.list(dv.pages("#a and [[Seed library]]").where(p => p.public_note)) -->',
            '<!-- dataview-serializer-js: dv.pages().where(p => p.public_note) -->',
            '<!-- QueryToSerializeManual: LIST FROM #a AND [[Seed library]] WHERE public_note -->'
        ]) {
            expect(queryShape(line)).toEqual(ASK)
        }
    })

    test('a dot only inside a plain number', () => {
        expect(
            queryShape(
                block('LIST FROM #a AND [[Seed library]] WHERE rating >= 10.25 SORT file.name')
            )
        ).toEqual(narrowed(['Seed library'], ['#a']))
        for (const where of ['p1.2k > 0', 'x > 1.2k', 'p1.2 > 0', 'x_1.2 > 0', 'x > 1.2.3']) {
            expect(queryShape(block(`LIST FROM #a AND [[Seed library]] WHERE ${where}`))).toEqual(
                ASK
            )
        }
    })

    test('a cut or odd line is asked', () => {
        for (const line of [
            '<!-- QueryToSerialize: LIST FROM #a AND [[Seed library]] WHERE public_note',
            '<!-- QueryToSerialize: LIST',
            '<!-- QueryToSerialize: -->',
            `${block('LIST FROM #a AND [[Seed library]] WHERE public_note')} <!-- SerializedQuery: x -->`,
            `${block('LIST FROM #a AND [[Seed library]] WHERE public_note')} and more`,
            `${block('LIST FROM #a AND [[Seed library]] WHERE public_note')}${block('LIST FROM "x" WHERE public_note')}`,
            'no marker at all'
        ]) {
            expect(queryShape(line)).toEqual(ASK)
        }
    })
})

/** A note with these lines of queries and a frozen output. */
const noteWith = (...queries: string[]): string =>
    [
        '# A list',
        '',
        ...queries.flatMap((query) => [block(query), '<!-- SerializedQuery END -->']),
        ''
    ].join('\n')

/**
 * Links as Obsidian resolves them: by the base name, from any note. A note of
 * `outgoing` carries the tags of `tags`, by default `#a` and `#b`.
 */
function linksOf(
    outgoing: Record<string, readonly string[]>,
    files: readonly string[],
    tags: Record<string, readonly string[]> = {}
): NoteLinks {
    return {
        resolve: (link) =>
            files.find((file) => file === `${link}.md` || file.endsWith(`/${link}.md`)),
        linksOf: (path) => {
            const targets = outgoing[path]
            return targets === undefined ? undefined : new Set(targets)
        },
        tagsOf: (path) =>
            outgoing[path] === undefined ? undefined : new Set(tags[path] ?? ['#a', '#b'])
    }
}

describe('the notes whose list can change (R131)', () => {
    const SEEDS = 'Beds/Seed library.md'
    const FROST = 'Frost dates.md'
    const WRITTEN = 'Notes/Tomato sowing.md'
    const OTHER = 'Notes/Pea trellis.md'
    const FILES = [SEEDS, FROST, WRITTEN, OTHER]
    const SEED_LIST = {
        path: 'Lists/Seed notes.md',
        text: noteWith('LIST FROM #a AND [[Seed library]] WHERE public_note')
    }
    const FROST_LIST = {
        path: 'Lists/Frost notes.md',
        text: noteWith('LIST FROM [[Frost dates]] AND #a WHERE public_note')
    }

    test('a note is asked only when a written note links to the note that its query names', () => {
        // The links of Obsidian cover the text, the properties and the embeds,
        // and a link with an alias resolves to its note: all are in its links.
        const links = linksOf({ [WRITTEN]: [SEEDS] }, FILES)
        expect(changedLists([SEED_LIST, FROST_LIST], [WRITTEN], links)).toEqual({
            asked: [SEED_LIST.path],
            leftOut: [FROST_LIST.path]
        })
    })

    test('a note of another shape is always asked', () => {
        const folder = {
            path: 'Lists/Folder.md',
            text: noteWith('LIST FROM "Notes" WHERE public_note')
        }
        const js = {
            path: 'Lists/Script.md',
            text: '<!-- DataviewJSToSerialize: dv.pages().where(p => p.public_note) -->\n'
        }
        const links = linksOf({ [WRITTEN]: [] }, FILES)
        expect(changedLists([folder, js, FROST_LIST], [WRITTEN], links)).toEqual({
            asked: [folder.path, js.path],
            leftOut: [FROST_LIST.path]
        })
    })

    test('a note with several queries is left out only when none can change', () => {
        const both = {
            path: 'Lists/Both.md',
            text: noteWith(
                'LIST FROM #a AND [[Frost dates]] WHERE public_note',
                'LIST FROM #b AND [[Seed library]] WHERE public_note'
            )
        }
        const mixed = {
            path: 'Lists/Mixed.md',
            text: noteWith(
                'LIST FROM #a AND [[Frost dates]] WHERE public_note',
                'LIST FROM #b OR #c WHERE public_note'
            )
        }
        // Every marker line counts, also one that does not name public_note.
        const other = {
            path: 'Lists/Other.md',
            text: noteWith(
                'LIST FROM #a AND [[Frost dates]] WHERE public_note',
                'LIST FROM #b OR #c'
            )
        }
        const inline = {
            path: 'Lists/Inline.md',
            text: `${noteWith('LIST FROM #a AND [[Frost dates]] WHERE public_note')}<!-- IQ: =this.rating -->\n`
        }
        const quiet = {
            path: 'Lists/Quiet.md',
            text: noteWith(
                'LIST FROM #a AND [[Frost dates]] WHERE public_note',
                'TABLE rating FROM [[Frost dates]] AND #b SORT rating DESC'
            )
        }
        const links = linksOf({ [WRITTEN]: [SEEDS] }, FILES)
        expect(changedLists([both, mixed, other, inline, quiet], [WRITTEN], links)).toEqual({
            asked: [both.path, mixed.path, other.path, inline.path],
            leftOut: [quiet.path]
        })
    })

    // Cases of the review of issue 186: the serializer reads a query over
    // several lines (`QueryToSerialize...:[\s\S]*?-->`).
    test('a holder with a safe line and a query cut over two lines is asked', () => {
        const text = [
            '<!-- QueryToSerialize: LIST FROM [[Seed library]] WHERE public_note -->',
            '<!-- QueryToSerialize: LIST FROM #topic',
            'WHERE public_note -->'
        ].join('\n')
        const links = linksOf({ [WRITTEN]: [OTHER] }, FILES)
        expect(changedLists([{ path: 'Holder.md', text }], [WRITTEN], links).asked).toEqual([
            'Holder.md'
        ])
    })

    test('a holder whose second query names public_note on a later line only is asked', () => {
        const text = [
            '<!-- QueryToSerialize: LIST FROM [[Seed library]] AND #a WHERE public_note -->',
            '<!-- dataview-serializer-query: TABLE file.link',
            'FROM "Journal"',
            'WHERE public_note = true',
            '-->'
        ].join('\n')
        const links = linksOf({ [WRITTEN]: [OTHER] }, FILES)
        expect(changedLists([{ path: 'Holder.md', text }], [WRITTEN], links).asked).toEqual([
            'Holder.md'
        ])
    })

    test('a target in two folders counts by the file that Obsidian resolves from the holder', () => {
        const NEAR = 'Lists/Seed library.md'
        const holder = {
            path: 'Lists/Seed notes.md',
            text: noteWith('LIST FROM #a AND [[Seed library]] WHERE public_note')
        }
        // Obsidian takes the file beside the holder first.
        const links = (target: string): NoteLinks => ({
            resolve: (link, from) =>
                link === 'Seed library' && from.startsWith('Lists/') ? NEAR : undefined,
            linksOf: () => new Set([target]),
            tagsOf: () => new Set(['#a'])
        })
        expect(changedLists([holder], [WRITTEN], links(SEEDS))).toEqual({
            asked: [],
            leftOut: [holder.path]
        })
        expect(changedLists([holder], [WRITTEN], links(NEAR))).toEqual({
            asked: [holder.path],
            leftOut: []
        })
    })

    test('a target that Obsidian does not resolve is asked', () => {
        const missing = {
            path: 'Lists/Missing.md',
            text: noteWith('LIST FROM #a AND [[Nowhere]] WHERE public_note')
        }
        const links = linksOf({ [WRITTEN]: [] }, FILES)
        expect(changedLists([missing], [WRITTEN], links)).toEqual({
            asked: [missing.path],
            leftOut: []
        })
    })

    test('a written note whose links Obsidian does not know asks every note, and says so', () => {
        const links = linksOf({ [WRITTEN]: [] }, FILES)
        expect(changedLists([SEED_LIST, FROST_LIST], [WRITTEN, OTHER], links)).toEqual({
            asked: [SEED_LIST.path, FROST_LIST.path],
            leftOut: [],
            linksUnknown: OTHER
        })
    })

    test('a note whose own state property the run wrote is asked', () => {
        const links = linksOf({ [FROST_LIST.path]: [] }, FILES)
        expect(changedLists([FROST_LIST], [FROST_LIST.path], links)).toEqual({
            asked: [FROST_LIST.path],
            leftOut: []
        })
    })

    test('the target is resolved from the note that holds the query', () => {
        const asked: { link: string; from: string }[] = []
        const links: NoteLinks = {
            resolve: (link, from) => {
                asked.push({ link, from })
                return SEEDS
            },
            linksOf: () => new Set([SEEDS]),
            tagsOf: () => new Set(['#a'])
        }
        expect(changedLists([SEED_LIST], [WRITTEN], links).asked).toEqual([SEED_LIST.path])
        expect(asked).toEqual([{ link: 'Seed library', from: SEED_LIST.path }])
    })

    describe('the self link and the tags of the FROM (issue 186)', () => {
        const HOLDER = 'Kinds/Seed kind.md'
        const MAIN = {
            path: HOLDER,
            text: noteWith(
                'LIST FROM #kind/thing AND [[]] WHERE public_note = true SORT file.name ASC'
            )
        }
        const FILES_HERE = [...FILES, HOLDER]

        test('the self link: asked when a written note links to the holder, left out when none does', () => {
            const tags = { [WRITTEN]: ['#kind/thing'] }
            expect(
                changedLists([MAIN], [WRITTEN], linksOf({ [WRITTEN]: [HOLDER] }, FILES_HERE, tags))
            ).toEqual({ asked: [HOLDER], leftOut: [] })
            expect(
                changedLists([MAIN], [WRITTEN], linksOf({ [WRITTEN]: [SEEDS] }, FILES_HERE, tags))
            ).toEqual({ asked: [], leftOut: [HOLDER] })
        })

        test('a written note that links to the holder but lacks the tag leaves it out', () => {
            const links = linksOf({ [WRITTEN]: [HOLDER] }, FILES_HERE, {
                [WRITTEN]: ['#kind/other']
            })
            expect(changedLists([MAIN], [WRITTEN], links).leftOut).toEqual([HOLDER])
        })

        test('the link and the tags must hold for one written note', () => {
            const links = linksOf({ [WRITTEN]: [HOLDER], [OTHER]: [] }, FILES_HERE, {
                [WRITTEN]: ['#other'],
                [OTHER]: ['#kind/thing']
            })
            expect(changedLists([MAIN], [WRITTEN, OTHER], links).leftOut).toEqual([HOLDER])
        })

        const tagged = (query: string): { path: string; text: string } => ({
            path: 'Lists/Tagged.md',
            text: noteWith(query)
        })
        const FORMS = [
            'LIST FROM #kind WHERE public_note = true SORT file.name ASC',
            'LIST FROM #kind AND !#kind/old AND -#draft WHERE public_note = true SORT file.name ASC',
            'LIST FROM #kind AND (#herbs OR #roots) WHERE public_note = true SORT file.name ASC'
        ]

        test('each tag form: asked when a written note carries the tag or a sub-tag, in any letter case', () => {
            for (const form of FORMS) {
                for (const tag of ['#kind', '#kind/thing', '#Kind/Deep/Tag', '#KIND']) {
                    const links = linksOf({ [WRITTEN]: [] }, FILES, { [WRITTEN]: [tag] })
                    expect(changedLists([tagged(form)], [WRITTEN], links).asked).toEqual([
                        'Lists/Tagged.md'
                    ])
                }
            }
        })

        test('each tag form: left out when no written note carries the tag', () => {
            for (const form of FORMS) {
                for (const tags of [[], ['#kinds'], ['#other/kind'], ['#herbs']]) {
                    const links = linksOf({ [WRITTEN]: [] }, FILES, { [WRITTEN]: tags })
                    expect(changedLists([tagged(form)], [WRITTEN], links).leftOut).toEqual([
                        'Lists/Tagged.md'
                    ])
                }
            }
        })

        test('each tag form: asked, with the reason, when Obsidian does not know the tags of a written note', () => {
            for (const form of FORMS) {
                const links: NoteLinks = {
                    resolve: () => undefined,
                    linksOf: () => new Set(),
                    tagsOf: () => undefined
                }
                expect(changedLists([tagged(form)], [WRITTEN], links)).toEqual({
                    asked: ['Lists/Tagged.md'],
                    leftOut: [],
                    linksUnknown: WRITTEN
                })
            }
        })
    })

    test('with no written note, no list of the safe shape can change', () => {
        expect(changedLists([SEED_LIST, FROST_LIST], [], linksOf({}, FILES))).toEqual({
            asked: [],
            leftOut: [SEED_LIST.path, FROST_LIST.path]
        })
    })
})
