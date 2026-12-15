import { afterEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { rejectionOf } from '@dsebastien-website/testing'
import type { VaultStats } from '../../plugin/src/app/stats-schema.ts'
import { STORE_STATS_FILE } from '../../plugin/src/publishing/tool.ts'
import type { Product } from './ads/catalog.ts'
import { resolverMapFor, STATS_PAGE_FILE } from './site-files.ts'
import {
    formatBytes,
    heatmapOf,
    monthLabel,
    NO_STATS_LINE,
    readVaultStats,
    STATS_FILE,
    STATS_PATH,
    statsAdOf,
    statsPageOf,
    statsProblemsText
} from './stats.ts'

// The stats page (issue 58, slice C): the build reads `stats.json` of the
// content store, checks it with the schema of the plugin, and builds what the
// page shows. Every value here is invented.

const SITE = fileURLToPath(new URL('..', import.meta.url))

function readingTime(minutes: number, formatted: string) {
    return { minutes, formatted }
}

function periodic(count: number, words: number) {
    return {
        count,
        words,
        average_words: Math.round(words / count),
        internal_links: 0,
        average_internal_links: 0,
        books: 0,
        reading_minutes: 0,
        reading_hours: 0,
        reading_time: readingTime(0, '0 minutes'),
        books_equivalent: '0.00'
    }
}

function noteType(count: number, name: string, status?: Record<string, number>) {
    return {
        count,
        formatted_name: name,
        words: count * 100,
        average_words: 100,
        average_internal_links: '1.0',
        created_by_year: { '2031': count },
        ...(status === undefined ? {} : { status })
    }
}

/** The stats of an invented vault, measured on 2031-04-01. */
function sample(): VaultStats {
    return {
        generated_at: '2031-04-01 12:30:00',
        overall: {
            total_notes: 1200,
            total_words: 730000,
            reading_time: readingTime(3041.7, '2 days, 2 hours, 41 minutes'),
            books_equivalent: 7.3,
            content_age: {
                average_days: { days: 200, formatted: '6 months, 18 days' },
                oldest_note: { days: 730, formatted: '2 years', date: '2029-04-01' },
                newest_note: { days: 0, formatted: '0 days', date: '2031-04-01' },
                updates: {
                    last_week: { count: 12, percentage: '1.0' },
                    last_month: { count: 60, percentage: '5.0' },
                    last_quarter: { count: 240, percentage: '20.0' },
                    last_year: { count: 600, percentage: '50.0' },
                    this_year: { count: 300, percentage: '25.0' }
                }
            },
            links: {
                internal: { count: 4800, average: '4.0' },
                external: { count: 600, average: '0.5' }
            },
            note_types: {
                seeds: noteType(30, 'Seeds', { done: 10, active: 5, backlog: 15 }),
                beds: noteType(300, 'Beds'),
                tools: noteType(30, 'Tools', { done: 20 }),
                ponds: noteType(5, 'Ponds', { backlog: 5 })
            },
            note_type_coverage: { typed: 900, untyped: 250, excluded: 50 },
            periodic_notes: {
                weekly: periodic(10, 3000),
                daily: periodic(400, 80000)
            },
            folders: {
                count: 40,
                top_folders: {
                    'Garden/Beds': {
                        words: 50000,
                        internal_links: 900,
                        note_count: 310,
                        reading_time: readingTime(208, '3 hours, 28 minutes'),
                        books_equivalent: '0.50',
                        growth_rate: '12.5'
                    }
                }
            },
            tags: {
                total: 150,
                total_area_notes: 400,
                notes_without_tags: { count: 100, percentage: '8.3' },
                average_per_note: '2.5',
                top_tags: { compost: { count: 40, formatted_name: 'Compost' } }
            },
            mocs: { count: 25, average_links: '18.0' },
            people_notes: { count: 80, internal_links: 160, average_links: '2.0' },
            ai: { skills: 12, agents: 3, wikis: 1 },
            activity: {
                created_by_month: { '2031-01': 10, '2030-11': 5, '2031-03': 20 },
                created_by_day: {
                    '2031-04-01': 2,
                    '2031-03-30': 6,
                    '2031-03-23': 6,
                    '2030-01-05': 9
                },
                age_distribution: {
                    '0-1m': 60,
                    '1-6m': 240,
                    '6-12m': 300,
                    '1-2y': 400,
                    '2y+': 200
                },
                daily_note_streak: { current: 40, longest: 400 },
                git_commits_by_month: { '2031-04': 7, '2029-01': 99, '2031-02': 3 }
            },
            total_tasks: 900,
            special_files: { canvases: 6, templates: 30, attachments: { public: 450 } },
            size: {
                total_bytes: 52428800,
                md_files_bytes: 10485760,
                attachments_bytes: 41943040,
                git_commits: 2500
            }
        },
        publication: {
            total_published: 700,
            published_notes_md: 600,
            public_ratio: { public: 600, private: 600, percentage: '50.0' },
            published_words: 400000,
            reading_time: readingTime(1666.7, '1 day, 3 hours, 46 minutes'),
            books_equivalent: 4,
            topics: {
                compost: { count: 40, formatted_name: 'Compost', growth_rate: '1.5' },
                water: { count: 90, formatted_name: 'Water', growth_rate: '3.0' }
            },
            published_by_year: { '2031': 100, '2030': 500 },
            published_by_month: { '2031-02': 40, '2030-12': 60 }
        }
    }
}

let folder: string | undefined

afterEach(async () => {
    if (folder !== undefined) {
        await rm(folder, { recursive: true, force: true })
        folder = undefined
    }
})

async function store(stats?: string): Promise<string> {
    const cache = join(SITE, '.cache')
    await mkdir(cache, { recursive: true })
    folder = await mkdtemp(join(cache, 'stats-spec-'))
    if (stats !== undefined) {
        await writeFile(join(folder, 'stats.json'), stats)
    }
    return folder
}

describe('the stats file of the content store', () => {
    test('is the file that a publication of the plugin seals', () => {
        expect(STATS_FILE).toBe('stats.json')
        expect(STATS_FILE).toBe(STORE_STATS_FILE)
    })

    test('gives no stats to a build with no content store', async () => {
        expect(await readVaultStats(undefined)).toBeUndefined()
    })

    test('gives no stats when the content store has no stats file', async () => {
        expect(await readVaultStats(await store())).toBeUndefined()
    })

    test('gives the stats of a file that keeps the schema', async () => {
        expect(await readVaultStats(await store(JSON.stringify(sample())))).toEqual(sample())
    })

    test('stops the build when the file is no JSON', async () => {
        const message = await rejectionOf(readVaultStats(await store('{ "generated_at": ')))
        expect(message).toBe('stats.json of the content store is not JSON')
    })

    test('stops the build when the file is over 1 MB', async () => {
        const message = await rejectionOf(readVaultStats(await store(' '.repeat(1024 * 1024 + 1))))
        expect(message).toBe('stats.json of the content store is over 1 MB')
    })

    test('stops the build with the file and its first problems when it breaks the schema', async () => {
        const broken = { ...sample(), generated_at: 'today', extra: 1 }
        const message = await rejectionOf(readVaultStats(await store(JSON.stringify(broken))))
        expect(message).toBe(
            'stats.json of the content store breaks the schema of the stats (2 problems): generated_at is not a time (YYYY-MM-DD HH:mm:ss); extra is not a field of the stats'
        )
    })

    test('stops the build when a month of a record is no month', async () => {
        const text = JSON.stringify(sample())
            .replace('"2031-01":10', '"2031-13":10')
            .replace('"2031-04":7', '"2031-00":7')
        const message = await rejectionOf(readVaultStats(await store(text)))
        expect(message).toBe(
            'stats.json of the content store breaks the schema of the stats (2 problems): overall.activity.created_by_month.2031-13 is not a month (YYYY-MM); overall.activity.git_commits_by_month.2031-00 is not a month (YYYY-MM)'
        )
    })

    test('stops the build when a record by month spans more than 600 months', async () => {
        const text = JSON.stringify(sample()).replace('"2030-12":60', '"0000-01":60')
        const message = await rejectionOf(readVaultStats(await store(text)))
        expect(message).toBe(
            'stats.json of the content store breaks the schema of the stats (1 problem): publication.published_by_month spans 24374 months, more than 600'
        )
    })

    test('names the first 5 problems and counts the others', () => {
        expect(statsProblemsText(['a', 'b', 'c', 'd', 'e', 'f', 'g'])).toBe(
            'a; b; c; d; e, and 2 more'
        )
        expect(statsProblemsText(['a'])).toBe('a')
    })

    test('cuts a long problem', () => {
        expect(statsProblemsText([`${'x'.repeat(200)} is not a count`])).toBe(`${'x'.repeat(120)}…`)
    })

    test('has one line for the build log when it is missing', () => {
        expect(NO_STATS_LINE).toBe(
            '[stats] the content store has no stats.json: the build has no stats page and no link to it'
        )
    })
})

describe('the address of the stats page', () => {
    test('is /-/stats, in the resolver map only when the build has stats', () => {
        expect(STATS_PATH).toBe('/-/stats')
        expect(STATS_PAGE_FILE).toBe('-/stats.html')
        expect(resolverMapFor([]).pages[STATS_PATH]).toBeUndefined()
        expect(
            resolverMapFor([], [], [], [], [], { published: [], removed: [] }, true).pages[
                STATS_PATH
            ]
        ).toBe('-/stats.html')
    })
})

describe('the words of the page', () => {
    test('name a month', () => {
        expect(monthLabel('2031-01')).toBe('Jan 2031')
        expect(monthLabel('2031-12')).toBe('Dec 2031')
    })

    test('give a size in bytes in the unit that fits', () => {
        expect(formatBytes(0)).toBe('0 bytes')
        expect(formatBytes(512)).toBe('512 bytes')
        expect(formatBytes(1536)).toBe('1.5 KB')
        expect(formatBytes(52428800)).toBe('50 MB')
        expect(formatBytes(3 * 1024 ** 3)).toBe('3 GB')
    })
})

describe('the heat map of the notes created by day', () => {
    test('ends on the day of the stats, from the Monday of its first week', () => {
        const heat = heatmapOf(
            { '2031-04-01': 2, '2031-03-30': 6, '2031-03-23': 3 },
            '2031-04-01',
            2
        )
        // 2031-04-01 is a Tuesday: two weeks back, from Monday 2031-03-17.
        expect(heat.weeks).toBe(3)
        expect(heat.days.length).toBe(16)
        expect(heat.days[0]).toEqual({
            date: '2031-03-17',
            count: 0,
            level: 0,
            week: 0,
            weekday: 0
        })
        expect(heat.days.at(-1)).toEqual({
            date: '2031-04-01',
            count: 2,
            level: 2,
            week: 2,
            weekday: 1
        })
        expect(heat.days.find((day) => day.date === '2031-03-30')?.level).toBe(4)
        expect(heat.days.find((day) => day.date === '2031-03-23')?.level).toBe(3)
        expect(heat.total).toBe(11)
        expect(heat.busiest).toEqual({ date: '2031-03-30', count: 6 })
        expect(heat.months).toEqual([])
    })

    test('gives the levels by rank, so one busy day leaves the others their levels', () => {
        const heat = heatmapOf(
            { '2031-03-24': 1, '2031-03-25': 2, '2031-03-26': 3, '2031-03-27': 1000 },
            '2031-03-30',
            1
        )
        expect(heat.days.slice(0, 5).map((day) => day.level)).toEqual([1, 2, 3, 4, 0])
    })

    test('names a month over the week of its first day', () => {
        const heat = heatmapOf({}, '2031-04-08', 2)
        expect(heat.months).toEqual([{ week: 2, label: 'Apr' }])
        expect(heat.busiest).toBeUndefined()
        expect(heat.total).toBe(0)
    })

    test('reads no day outside its weeks, and the first of two equal days is the busiest', () => {
        const heat = heatmapOf(
            { '2031-03-24': 4, '2031-03-25': 4, '2030-03-24': 50 },
            '2031-03-30',
            1
        )
        expect(heat.total).toBe(8)
        expect(heat.busiest).toEqual({ date: '2031-03-24', count: 4 })
    })
})

describe('what the page shows', () => {
    const page = statsPageOf(sample())

    test('the day and the time of the stats', () => {
        expect(page.day).toBe('2031-04-01')
        expect(page.measured).toBe('1 April 2031')
    })

    test('a description of its own', () => {
        expect(page.description).toBe(
            'The statistics of the notes of Sébastien’s Notes on 1 April 2031: 1,200 notes, 730,000 words and 600 published notes, how they grow and what they hold.'
        )
    })

    test('the main figures', () => {
        expect(page.headline).toEqual([
            { label: 'Notes', value: '1,200', detail: '600 published (50.0%)' },
            { label: 'Words', value: '730,000', detail: 'about 7 books' },
            { label: 'Internal links', value: '4,800', detail: '4.0 per note' },
            { label: 'Day streak', value: '40', detail: 'longest: 400 days' }
        ])
    })

    test('the figures that put the numbers in words', () => {
        expect(page.equivalents).toEqual([
            {
                label: 'Reading time',
                value: '2 days, 2 hours, 41 minutes',
                detail: 'to read every note'
            },
            {
                label: 'Words per day',
                value: '1,000',
                detail: 'since the oldest note, 2 years ago'
            },
            { label: 'Published words', value: '400,000', detail: 'about 4 books' },
            { label: 'Git commits', value: '2,500', detail: 'in the history of the vault' }
        ])
    })

    test('the notes made, month after month, with no month left out', () => {
        expect(page.cumulative).toEqual([
            { label: 'Nov 2030', value: 5 },
            { label: 'Dec 2030', value: 5 },
            { label: 'Jan 2031', value: 15 },
            { label: 'Feb 2031', value: 15 },
            { label: 'Mar 2031', value: 35 }
        ])
        expect(page.publishedByMonth).toEqual([
            { label: 'Dec 2030', value: 60 },
            { label: 'Jan 2031', value: 0 },
            { label: 'Feb 2031', value: 40 }
        ])
        expect(page.publishedByYear).toEqual([
            { label: '2030', value: 500 },
            { label: '2031', value: 100 }
        ])
    })

    test('a text alternative of each chart over time', () => {
        expect(page.labels).toEqual({
            cumulative:
                'Line chart of the notes in the vault at the end of each month, from 5 in Nov 2030 to 35 in Mar 2031.',
            published:
                'Line chart of the notes published each month, from Dec 2030 to Feb 2031, at most 60 in a month.',
            commits:
                'Bar chart of the git commits of each month, from May 2029 to Apr 2031, 10 in all.'
        })
    })

    test('a text alternative that says when a chart has no data yet', () => {
        const empty = sample()
        const none = statsPageOf({
            ...empty,
            overall: {
                ...empty.overall,
                activity: { ...empty.overall.activity, created_by_month: {} }
            },
            publication: { ...empty.publication, published_by_month: {} }
        })
        expect(none.cumulative).toEqual([])
        expect(none.labels.cumulative).toBe(
            'Line chart of the notes in the vault at the end of each month: no data yet.'
        )
        expect(none.labels.published).toBe(
            'Line chart of the notes published each month: no data yet.'
        )
    })

    test('the commits of the last 24 months, to the month of the stats', () => {
        expect(page.commits.length).toBe(24)
        expect(page.commits[0]).toEqual({ label: 'May 2029', value: 0 })
        expect(page.commits.at(-3)).toEqual({ label: 'Feb 2031', value: 3 })
        expect(page.commits.at(-1)).toEqual({ label: 'Apr 2031', value: 7 })
    })

    test('the heat maps of a year and of half a year, with the notes of each month', () => {
        expect(page.year.weeks).toBe(53)
        expect(page.year.total).toBe(14)
        expect(page.halfYear.weeks).toBe(27)
        expect(page.yearByMonth.at(-1)).toEqual({ label: 'Apr 2031', value: 2 })
        expect(page.yearByMonth.at(-2)).toEqual({ label: 'Mar 2031', value: 12 })
        expect(page.yearByMonth.length).toBe(13)
    })

    test('the share of the published notes', () => {
        expect(page.ratio).toEqual({ public: '600', private: '600', percentage: '50.0', share: 50 })
    })

    test('the note types, the largest first, each as a share of the largest', () => {
        expect(page.noteTypes).toEqual([
            { label: 'Beds', value: '300', share: 100 },
            { label: 'Seeds', value: '30', share: 10 },
            { label: 'Tools', value: '30', share: 10 },
            { label: 'Ponds', value: '5', share: 5 / 3 }
        ])
    })

    test('the age of the notes', () => {
        expect(page.ages.map((age) => [age.label, age.value])).toEqual([
            ['Under 1 month', '60'],
            ['1 to 6 months', '240'],
            ['6 to 12 months', '300'],
            ['1 to 2 years', '400'],
            ['Over 2 years', '200']
        ])
        expect(page.ages[3]?.share).toBe(100)
        expect(page.youngShare).toBe('25')
    })

    test('the progress of the note types with done or active notes, the most done first', () => {
        expect(page.progress).toEqual([
            { label: 'Tools', done: 20, active: 0, total: 30, doneShare: 200 / 3, activeShare: 0 },
            {
                label: 'Seeds',
                done: 10,
                active: 5,
                total: 30,
                doneShare: 100 / 3,
                activeShare: 50 / 3
            }
        ])
        expect(page.coverage).toBe('900 notes (75%) have one of the 4 note types.')
    })

    test('the topics, the largest first', () => {
        expect(page.topics).toEqual([
            { label: 'Water', count: '90' },
            { label: 'Compost', count: '40' }
        ])
    })

    /** The sample with the key `key` after `before` renamed `__proto__`, as JSON.parse reads it: an own key. */
    function withProto(before: string, key: string): VaultStats {
        const text = JSON.stringify(sample())
        expect(text).toContain(`${before}"${key}":`)
        return JSON.parse(text.replace(`${before}"${key}":`, `${before}"__proto__":`)) as VaultStats
    }

    test('a record key with the name of a field of every object is a key like any other', () => {
        const topics = statsPageOf(withProto('"topics":{', 'compost'))
        expect(topics.topics.map((topic) => topic.label)).toEqual(['Water', 'Compost'])
        const types = statsPageOf(withProto('', 'beds'))
        expect(types.noteTypes[0]).toEqual({ label: 'Beds', value: '300', share: 100 })
        const periodic = statsPageOf(withProto('', 'weekly'))
        expect(periodic.periodic.map((figure) => figure.label)).toEqual([
            'Daily notes',
            '__proto__ notes'
        ])
        const folders = statsPageOf(withProto('', 'Garden/Beds'))
        expect(folders.folders.map((folder) => [folder.name, folder.notes])).toEqual([
            ['__proto__', '310']
        ])
        const status = statsPageOf(withProto('"status":{"done":10,"active":5,', 'backlog'))
        expect(status.progress.find((type) => type.label === 'Seeds')).toEqual({
            label: 'Seeds',
            done: 10,
            active: 5,
            total: 30,
            doneShare: 100 / 3,
            activeShare: 50 / 3
        })
        expect(({} as Record<string, unknown>)['count']).toBeUndefined()
        expect(({} as Record<string, unknown>)['backlog']).toBeUndefined()
    })

    test('the periodic notes, from the day to the year', () => {
        expect(page.periodic).toEqual([
            { label: 'Daily notes', value: '400', detail: 'about 200 words each' },
            { label: 'Weekly notes', value: '10', detail: 'about 300 words each' }
        ])
    })

    test('the largest folders of the site', () => {
        expect(page.folders).toEqual([
            {
                name: 'Beds',
                path: 'Garden/Beds',
                notes: '310',
                words: '50,000',
                growth: '12.5'
            }
        ])
    })

    test('the AI assets, the parts of the vault and its freshness', () => {
        expect(page.ai).toEqual([
            { label: 'AI skills', value: '12', detail: 'in the vault' },
            { label: 'AI agents', value: '3', detail: 'in the vault' },
            { label: 'LLM wikis', value: '1', detail: 'in the vault' }
        ])
        expect(page.engine).toEqual([
            { label: 'Vault size', value: '50 MB', detail: '10 MB of Markdown' },
            { label: 'Attachments', value: '450', detail: 'public images and files' },
            { label: 'Maps of content', value: '25', detail: '18.0 links each' },
            { label: 'Tags', value: '150', detail: '2.5 per note' },
            { label: 'People notes', value: '80', detail: '2.0 links each' },
            { label: 'Tasks', value: '900', detail: 'in the notes' },
            { label: 'Canvases', value: '6', detail: 'canvas files' },
            { label: 'Templates', value: '30', detail: 'note templates' }
        ])
        expect(page.freshness).toEqual([
            { label: 'Last week', value: '12', detail: '1.0% of the notes' },
            { label: 'Last month', value: '60', detail: '5.0% of the notes' },
            { label: 'Last quarter', value: '240', detail: '20.0% of the notes' },
            { label: 'Last year', value: '600', detail: '50.0% of the notes' }
        ])
    })
})

describe('the ad at the end of the page', () => {
    function product(id: string, tags: string[]): Product {
        return {
            id,
            name: id,
            tags,
            href: `https://store.example/${id}`,
            featured: false,
            bestseller: false,
            bestValue: false,
            priority: 0
        }
    }

    test('takes the products of the store that match a knowledge base in Obsidian', () => {
        const products = [
            product('cooking', ['recipes']),
            product('starter', ['obsidian', 'pkm']),
            product('community', ['pkm', 'community'])
        ]
        expect(statsAdOf(products).map((one) => one.id)).toEqual(['starter', 'community'])
    })

    test('is empty with no catalog', () => {
        expect(statsAdOf([])).toEqual([])
    })
})
