import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BUDGET_SAMPLE, FIXTURE_CANVASES } from '@dsebastien-website/testing'
import { canonicalPath, folderPath, GRAPH_PATH } from '@dsebastien-website/resolver'
import {
    GROUP_IMAGE_CANVAS,
    VIDEO_CANVAS,
    startFixtureSite,
    type FixtureSite
} from './fixture-site.ts'
import { statsText, type VaultStats } from '../apps/plugin/src/app/stats-schema.ts'
import { UI_CONTAINER_IMAGE } from './ui-container.ts'

// The UI tests of the site (issue 92): Playwright opens the built fixture site
// with the budget sample in real browser engines. This script builds and
// serves the site (`fixture-site.ts`, at a fixed time), names the page of
// each page type, runs the suite of `apps/site/ui/` and stops the site.
//
//     bun run ui [-- <arguments of playwright test>]
//
// The screenshots are compared only in the pinned container image
// (`ui-container.ts`), which sets UI_CONTAINER to its name: fonts and drawing
// differ between systems. Elsewhere they are skipped, and the behavior and
// accessibility tests still run.

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const CONFIG = join(ROOT, 'apps', 'site', 'ui', 'playwright.config.ts')
const CLI = join(ROOT, 'node_modules', '@playwright', 'test', 'cli.js')

/** The time of the publications: the dates of the pages never change. */
const TIME = '2031-05-01T00:00:00Z'

/** The note of each page type of the suite (vault paths of the fixture vault and its budget sample). */
const NOTES = {
    short: '10 Garden/Rain barrel.md',
    long: BUDGET_SAMPLE.long,
    media: BUDGET_SAMPLE.media,
    hub: BUDGET_SAMPLE.hub,
    person: '30 People/Ada Quillfeather.md'
} as const

/** The reading time of a count of minutes, as the stats write it. */
function minutes(count: number) {
    return { minutes: count, formatted: `${String(count)} minutes` }
}

/**
 * The stats of an invented vault (issue 58): the site of the suite has the
 * stats page and its link in the footer. A day of each week of the year
 * before the time of the publications has notes, so the heat map is full.
 */
function statsSample(): VaultStats {
    const days: Record<string, number> = {}
    for (let week = 0; week < 52; week += 1) {
        const day = new Date(Date.parse(TIME) - week * 7 * 24 * 60 * 60 * 1000)
        days[day.toISOString().slice(0, 10)] = (week % 9) + 1
    }
    const months = (from: number, count: number): Record<string, number> =>
        Object.fromEntries(
            Array.from({ length: count }, (_, index) => [
                `${String(2029 + Math.floor((from + index) / 12))}-${String(((from + index) % 12) + 1).padStart(2, '0')}`,
                ((index * 7) % 23) + 3
            ])
        )
    const type = (count: number, name: string, status?: Record<string, number>) => ({
        count,
        formatted_name: name,
        words: count * 120,
        average_words: 120,
        average_internal_links: '2.0',
        created_by_year: { '2031': count },
        ...(status === undefined ? {} : { status })
    })
    const share = (count: number, percentage: string) => ({ count, percentage })
    return {
        generated_at: '2031-05-01 00:00:00',
        overall: {
            total_notes: 640,
            total_words: 96000,
            reading_time: minutes(400),
            books_equivalent: 0.96,
            content_age: {
                average_days: { days: 300, formatted: '9 months, 26 days' },
                oldest_note: { days: 850, formatted: '2 years, 4 months', date: '2029-01-02' },
                newest_note: { days: 0, formatted: '0 days', date: '2031-05-01' },
                updates: {
                    last_week: share(8, '1.3'),
                    last_month: share(40, '6.3'),
                    last_quarter: share(120, '18.8'),
                    last_year: share(400, '62.5'),
                    this_year: share(160, '25.0')
                }
            },
            links: {
                internal: { count: 2400, average: '3.8' },
                external: { count: 300, average: '0.5' }
            },
            note_types: {
                garden_notes: type(220, 'Garden Notes'),
                field_guides: type(80, 'Field Guides', { done: 30, active: 10, backlog: 40 }),
                seed_packets_of_the_long_winter_shelf: type(
                    40,
                    'Seed Packets of the Long Winter Shelf',
                    { done: 5 }
                ),
                tools: type(12, 'Tools', { active: 4 })
            },
            note_type_coverage: { typed: 352, untyped: 260, excluded: 28 },
            periodic_notes: {
                daily: {
                    count: 200,
                    words: 20000,
                    average_words: 100,
                    internal_links: 400,
                    average_internal_links: 2,
                    books: 0.2,
                    reading_minutes: 83,
                    reading_hours: 1.4,
                    reading_time: minutes(83),
                    books_equivalent: '0.20'
                },
                weekly: {
                    count: 30,
                    words: 6000,
                    average_words: 200,
                    internal_links: 90,
                    average_internal_links: 3,
                    books: 0.06,
                    reading_minutes: 25,
                    reading_hours: 0.4,
                    reading_time: minutes(25),
                    books_equivalent: '0.06'
                }
            },
            folders: {
                count: 12,
                top_folders: {
                    '10 Garden': {
                        words: 30000,
                        internal_links: 900,
                        note_count: 180,
                        reading_time: minutes(125),
                        books_equivalent: '0.30',
                        growth_rate: '6.2'
                    },
                    '50 Field guide/A folder with a long name that must wrap on a phone': {
                        words: 9000,
                        internal_links: 200,
                        note_count: 60,
                        reading_time: minutes(37),
                        books_equivalent: '0.09',
                        growth_rate: '2.1'
                    }
                }
            },
            tags: {
                total: 90,
                total_area_notes: 300,
                notes_without_tags: share(40, '6.3'),
                average_per_note: '2.1',
                top_tags: { compost: { count: 30, formatted_name: 'Compost' } }
            },
            mocs: { count: 9, average_links: '14.0' },
            people_notes: { count: 20, internal_links: 60, average_links: '3.0' },
            ai: { skills: 7, agents: 2, wikis: 1 },
            activity: {
                created_by_month: months(0, 28),
                created_by_day: days,
                age_distribution: { '0-1m': 40, '1-6m': 120, '6-12m': 240, '1-2y': 160, '2y+': 80 },
                daily_note_streak: { current: 30, longest: 400 },
                git_commits_by_month: months(4, 24)
            },
            total_tasks: 150,
            special_files: { canvases: 4, templates: 12, attachments: { public: 70 } },
            size: {
                total_bytes: 73400320,
                md_files_bytes: 2097152,
                attachments_bytes: 71303168,
                git_commits: 900
            }
        },
        publication: {
            total_published: 420,
            published_notes_md: 380,
            public_ratio: { public: 380, private: 260, percentage: '59.4' },
            published_words: 60000,
            reading_time: minutes(250),
            books_equivalent: 0.6,
            topics: {
                compost: { count: 30, formatted_name: 'Compost', growth_rate: '1.2' },
                water: { count: 55, formatted_name: 'Water', growth_rate: '2.4' },
                rain_barrels_and_other_ways_to_keep_water: {
                    count: 12,
                    formatted_name: 'Rain Barrels And Other Ways To Keep Water',
                    growth_rate: '0.4'
                }
            },
            published_by_year: { '2030': 300, '2031': 80 },
            published_by_month: months(12, 16)
        }
    }
}

/** A folder with no folder note: the site shows a list (URL-16). */
const LIST_FOLDER = '50 Field guide/Text'

/** The address of the page of all the backlinks of the hub note, read from its page. */
async function backlinksPage(site: FixtureSite): Promise<string> {
    const html = await (await fetch(`${site.url}${canonicalPath(NOTES.hub)}`)).text()
    const link = /href="(\/-\/backlinks\/[^"]+)"/u.exec(html)?.[1]
    if (link === undefined) {
        throw new Error('the page of the hub note has no link to the page of its backlinks')
    }
    return link
}

// The name alone is not enough: the browsers of the image must be there too.
const container = process.env['UI_CONTAINER'] === UI_CONTAINER_IMAGE && existsSync('/ms-playwright')
if (!container) {
    console.error(
        'The screenshots are skipped: they are compared only in the pinned container image ' +
            '(bun run ui:docker, or the job "ui" of CI). The behavior and accessibility tests run.'
    )
}

const stopping = new AbortController()
let site: FixtureSite | undefined
let code = 1
process.on('SIGINT', () => {
    stopping.abort()
})
process.on('SIGTERM', () => {
    stopping.abort()
})
try {
    site = await startFixtureSite({
        port: 0,
        sample: true,
        time: TIME,
        buildLog: false,
        signal: stopping.signal,
        stats: statsText(statsSample())
    })
    const pages = {
        home: '/',
        short: canonicalPath(NOTES.short),
        long: canonicalPath(NOTES.long),
        media: canonicalPath(NOTES.media),
        hub: canonicalPath(NOTES.hub),
        person: canonicalPath(NOTES.person),
        folder: folderPath(LIST_FOLDER),
        backlinks: await backlinksPage(site),
        notFound: '/-/a-page-that-does-not-exist',
        graph: GRAPH_PATH,
        // The page of a canvas, for the gestures of its board (issue 167): no page type of the screenshots.
        canvas: canonicalPath(`${FIXTURE_CANVASES[0] ?? ''}.md`),
        // A canvas with an image behind its groups (issue 179).
        canvasImages: canonicalPath(`${GROUP_IMAGE_CANVAS}.md`),
        // A canvas with link cards of a video (issue 169).
        canvasVideos: canonicalPath(`${VIDEO_CANVAS}.md`)
    }
    const run = Bun.spawn(['node', CLI, 'test', '--config', CONFIG, ...Bun.argv.slice(2)], {
        cwd: ROOT,
        env: {
            ...process.env,
            UI_BASE_URL: site.url,
            UI_PAGES: JSON.stringify(pages),
            UI_SCREENSHOTS: container ? '1' : '0'
        },
        stdout: 'inherit',
        stderr: 'inherit'
    })
    stopping.signal.addEventListener('abort', () => {
        run.kill()
    })
    code = await run.exited
} catch (error) {
    console.error(stopping.signal.aborted ? 'Stopped.' : error)
} finally {
    await site?.stop()
}
process.exit(code)
