import { describe, expect, test } from 'bun:test'
import { StatsBroken, statsText, vaultStatsFrom } from './stats-schema.ts'
import type { VaultStats } from './stats-schema.ts'

// The schema of the vault statistics (issue 58): `stats.json` is checked
// before the plugin writes it, and the build of the stats page reads it with
// the same check. Every value here is invented.

function readingTime(minutes: number, formatted: string) {
    return { minutes, formatted }
}

/** A valid file of an invented vault. */
function valid(): VaultStats {
    return {
        generated_at: '2031-04-01 12:00:00',
        overall: {
            total_notes: 4,
            total_words: 500,
            reading_time: readingTime(2, '2 minutes'),
            books_equivalent: 0.005,
            content_age: {
                average_days: { days: 10, formatted: '10 days' },
                oldest_note: { days: 30, formatted: '1 month', date: '2031-03-02' },
                newest_note: { days: 0, formatted: '0 days', date: '2031-04-01' },
                updates: {
                    last_week: { count: 1, percentage: '25.0' },
                    last_month: { count: 2, percentage: '50.0' },
                    last_quarter: { count: 4, percentage: '100.0' },
                    last_year: { count: 4, percentage: '100.0' },
                    this_year: { count: 4, percentage: '100.0' }
                }
            },
            links: {
                internal: { count: 3, average: '0.8' },
                external: { count: 1, average: '0.3' }
            },
            note_types: {
                seeds: {
                    count: 2,
                    formatted_name: 'Seeds',
                    words: 300,
                    average_words: 150,
                    average_internal_links: '1.0',
                    created_by_year: { '2031': 2 },
                    status: { done: 1, backlog: 1 }
                }
            },
            note_type_coverage: { typed: 2, untyped: 1, excluded: 1 },
            periodic_notes: {
                daily: {
                    count: 1,
                    words: 100,
                    average_words: 100,
                    internal_links: 0,
                    average_internal_links: 0,
                    books: 0.001,
                    reading_minutes: 0.4,
                    reading_hours: 0.006,
                    reading_time: readingTime(0.4, '0 minutes'),
                    books_equivalent: '0.00'
                }
            },
            folders: {
                count: 3,
                top_folders: {
                    'Beds/Seeds': {
                        words: 300,
                        internal_links: 2,
                        note_count: 2,
                        reading_time: readingTime(1, '1 minute'),
                        books_equivalent: '0.00',
                        growth_rate: '2.0'
                    }
                }
            },
            tags: {
                total: 2,
                total_area_notes: 2,
                notes_without_tags: { count: 0, percentage: '0.0' },
                average_per_note: '1.0',
                top_tags: { compost: { count: 2, formatted_name: 'Compost' } }
            },
            mocs: { count: 0, average_links: '0.0' },
            people_notes: { count: 0, internal_links: 0, average_links: '0.0' },
            ai: { skills: 1, agents: 1, wikis: 0 },
            activity: {
                created_by_month: { '2031-03': 1, '2031-04': 3 },
                created_by_day: { '2031-04-01': 3 },
                age_distribution: { '0-1m': 4, '1-6m': 0, '6-12m': 0, '1-2y': 0, '2y+': 0 },
                daily_note_streak: { current: 1, longest: 1 },
                git_commits_by_month: { '2031-04': 7 }
            },
            total_tasks: 2,
            special_files: { canvases: 1, templates: 1, attachments: { public: 1 } },
            size: { total_bytes: 900, md_files_bytes: 800, attachments_bytes: 100, git_commits: 7 }
        },
        publication: {
            total_published: 2,
            published_notes_md: 1,
            public_ratio: { public: 1, private: 3, percentage: '25.0' },
            published_words: 150,
            reading_time: readingTime(0.6, '1 minute'),
            books_equivalent: 0.0016,
            topics: { compost: { count: 1, formatted_name: 'Compost', growth_rate: '1.0' } },
            published_by_year: { '2031': 1 },
            published_by_month: { '2031-04': 1 }
        }
    }
}

/** The valid file with one change, made on a copy. */
function changed(change: (stats: Record<string, unknown>) => void): unknown {
    const copy = JSON.parse(JSON.stringify(valid())) as Record<string, unknown>
    change(copy)
    return copy
}

function at(value: unknown, ...keys: string[]): Record<string, unknown> {
    let current = value
    for (const key of keys) {
        current = (current as Record<string, unknown>)[key]
    }
    return current as Record<string, unknown>
}

function problemsOf(value: unknown): string[] {
    try {
        vaultStatsFrom(value)
        return []
    } catch (error) {
        return error instanceof StatsBroken ? [...error.problems] : ['not a StatsBroken']
    }
}

describe('the schema of the vault statistics (issue 58)', () => {
    test('a valid file passes, as it is', () => {
        expect(vaultStatsFrom(valid())).toEqual(valid())
    })

    test('a note type with no status passes', () => {
        const value = changed((stats) => {
            delete at(stats, 'overall', 'note_types', 'seeds')['status']
        })
        expect(problemsOf(value)).toEqual([])
    })

    test('a missing field is named by its place', () => {
        const value = changed((stats) => {
            delete at(stats, 'overall', 'size')['git_commits']
        })
        expect(problemsOf(value)).toEqual(['overall.size.git_commits is missing'])
    })

    test('a field that the schema does not know is refused: nothing more leaves the vault', () => {
        const value = changed((stats) => {
            at(stats, 'publication')['paths'] = ['Beds/Secret.md']
        })
        expect(problemsOf(value)).toEqual(['publication.paths is not a field of the stats'])
    })

    // The names of Object.prototype are fields like any other: a check with
    // `in` found them, so they left the vault unseen (review of slice B).
    test('a field with the name of a property of every object is refused, at the top and inside', () => {
        const text = JSON.stringify(valid()).replace(
            /^\{/u,
            '{"constructor":"Secret","__proto__":{"x":1},"toString":"Secret","hasOwnProperty":"Secret",'
        )
        const nested = text.replace(
            '"overall":{',
            '"overall":{"constructor":"Secret","__proto__":{"x":1},"toString":"Secret","hasOwnProperty":"Secret",'
        )

        expect(problemsOf(JSON.parse(nested) as unknown).sort()).toEqual(
            [
                '__proto__ is not a field of the stats',
                'constructor is not a field of the stats',
                'hasOwnProperty is not a field of the stats',
                'overall.__proto__ is not a field of the stats',
                'overall.constructor is not a field of the stats',
                'overall.hasOwnProperty is not a field of the stats',
                'overall.toString is not a field of the stats',
                'toString is not a field of the stats'
            ].sort()
        )
        expect(() => statsText(JSON.parse(nested) as VaultStats)).toThrow(StatsBroken)
    })

    test('a field that the object only inherits is missing', () => {
        const value = changed((stats) => {
            const overall = at(stats, 'overall')
            overall['size'] = Object.create(overall['size'] as object) as unknown
        })
        expect(problemsOf(value)).toEqual([
            'overall.size.total_bytes is missing',
            'overall.size.md_files_bytes is missing',
            'overall.size.attachments_bytes is missing',
            'overall.size.git_commits is missing'
        ])
    })

    test('a count that is not a whole number of zero or more is refused', () => {
        const value = changed((stats) => {
            at(stats, 'overall')['total_notes'] = -1
            at(stats, 'overall', 'activity', 'git_commits_by_month')['2031-04'] = 1.5
        })
        expect(problemsOf(value)).toEqual([
            'overall.total_notes is not a count',
            'overall.activity.git_commits_by_month.2031-04 is not a count'
        ])
    })

    test('a number that JSON cannot hold, a broken decimal text and a broken date are refused', () => {
        const value = changed((stats) => {
            at(stats, 'overall')['books_equivalent'] = 'many'
            at(stats, 'overall', 'links', 'internal')['average'] = 'NaN'
            at(stats, 'overall', 'content_age', 'oldest_note')['date'] = '2 March'
            at(stats, 'publication', 'published_by_month')['April'] = 1
        })
        expect(problemsOf(value)).toEqual([
            'overall.books_equivalent is not a number',
            'overall.content_age.oldest_note.date is not a date (YYYY-MM-DD)',
            'overall.links.internal.average is not a decimal number as text',
            'publication.published_by_month.April is not a month (YYYY-MM)'
        ])
    })

    test('a file that is not an object is refused', () => {
        expect(problemsOf([])).toEqual(['the stats is not an object'])
    })

    test('the text of the file is the checked stats as JSON with two spaces, and a broken one throws', () => {
        expect(statsText(valid())).toBe(`${JSON.stringify(valid(), null, 2)}\n`)
        const broken = changed((stats) => {
            at(stats, 'overall')['total_words'] = Number.POSITIVE_INFINITY
        }) as VaultStats
        expect(() => statsText(broken)).toThrow(StatsBroken)
    })
})
