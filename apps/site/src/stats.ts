import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { StatsBroken, vaultStatsFrom, type VaultStats } from '../../plugin/src/app/stats-schema.ts'
import type { Product } from './ads/catalog.ts'
import { adProductsOf } from './ads/matching.ts'
import { contentStoreFolder } from './content-store.ts'
import { SITE_NAME } from './site.ts'
import { largestOf, type ChartPoint, type HeatDay, type Heatmap } from './stats-charts.ts'

// The stats page (issue 58, slice C, STAT-01): the build reads `stats.json`
// at the root of the content store, which a publication of the plugin seals
// (slice B, R166), checks it with the schema of the plugin (slice A, R163),
// and builds what the page shows from it, and from nothing else (business
// rule 3). A store with no stats file builds with no stats page and no link
// to it; a file that breaks the schema stops the build. The records of the
// file have free keys (a topic can be named `__proto__`): they are read with
// `Object.entries()` only, never put into an object.

/** The path of the stats page. */
export const STATS_PATH = '/-/stats'

/** The stats file at the root of the content store: `STORE_STATS_FILE` of the plugin. */
export const STATS_FILE = 'stats.json'

/** The largest stats file that the build reads: a publication seals no larger one (R166). */
const MOST_STATS_BYTES = 1024 * 1024

/** The problems of a broken file that its message names: the others are counted. */
const MOST_SHOWN_PROBLEMS = 5

/** The longest problem that the message shows: a longer one is cut. */
const LONGEST_PROBLEM = 120

/** The most months that a series by month of the page spans: 50 years. */
export const MOST_MONTHS = 600

/** The line of the build log for a content store with no stats file. */
export const NO_STATS_LINE = `[stats] the content store has no ${STATS_FILE}: the build has no stats page and no link to it`

/** The problems of a broken stats file, for its message: the first 5, each cut, then the count of the others. */
export function statsProblemsText(problems: readonly string[]): string {
    const shown = problems
        .slice(0, MOST_SHOWN_PROBLEMS)
        .map((problem) =>
            problem.length > LONGEST_PROBLEM ? `${problem.slice(0, LONGEST_PROBLEM)}…` : problem
        )
    const more = problems.length - shown.length
    return `${shown.join('; ')}${more > 0 ? `, and ${String(more)} more` : ''}`
}

/**
 * The stats of the content store: none when the build has no content store
 * or the store has no stats file.
 *
 * @throws when the file cannot be read, is over 1 MB, is no JSON or breaks the schema: the build stops
 */
export async function readVaultStats(store: string | undefined): Promise<VaultStats | undefined> {
    if (store === undefined) {
        return undefined
    }
    // The build runs in Node: no API of Bun here. The size is read first:
    // a larger file is never read.
    const file = join(store, STATS_FILE)
    let text: string
    try {
        if ((await stat(file)).size > MOST_STATS_BYTES) {
            throw new Error(`${STATS_FILE} of the content store is over 1 MB`)
        }
        text = await readFile(file, 'utf8')
    } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
            return undefined
        }
        if (error instanceof Error && !('code' in error)) {
            throw error
        }
        throw new Error(`${STATS_FILE} of the content store cannot be read`, { cause: error })
    }
    let value: unknown
    try {
        value = JSON.parse(text)
    } catch {
        // The message of the parser can quote the file: it names only the file.
        throw new Error(`${STATS_FILE} of the content store is not JSON`)
    }
    let stats: VaultStats
    try {
        stats = vaultStatsFrom(value)
    } catch (error) {
        if (error instanceof StatsBroken) {
            // No cause: it holds every problem, and the message caps them.
            throw brokenStats(error.problems)
        }
        throw error
    }
    const months = monthProblemsOf(stats)
    if (months.length > 0) {
        throw brokenStats(months)
    }
    return stats
}

/** The error of a stats file that breaks the schema, with the file and its first problems. */
function brokenStats(problems: readonly string[]): Error {
    return new Error(
        `${STATS_FILE} of the content store breaks the schema of the stats (${String(problems.length)} ${problems.length === 1 ? 'problem' : 'problems'}): ${statsProblemsText(problems)}`
    )
}

/** The number of a month (`YYYY-MM`) from the year 0: the months between two are a subtraction. */
function monthIndex(month: string): number {
    return Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1
}

/**
 * The problems of the records by month of the page, which the schema lets
 * through: a month `00` or over `12`, and a record that spans more than
 * `MOST_MONTHS`, whose chart and table the page would fill month by month.
 */
export function monthProblemsOf(stats: VaultStats): string[] {
    const records = [
        ['overall.activity.created_by_month', stats.overall.activity.created_by_month],
        ['overall.activity.git_commits_by_month', stats.overall.activity.git_commits_by_month],
        ['publication.published_by_month', stats.publication.published_by_month]
    ] as const
    const problems: string[] = []
    for (const [place, record] of records) {
        const months = Object.keys(record).sort()
        const wrong = months.filter((month) => {
            const number = Number(month.slice(5, 7))
            return number < 1 || number > 12
        })
        for (const month of wrong) {
            problems.push(`${place}.${month} is not a month (YYYY-MM)`)
        }
        const first = months[0]
        const last = months.at(-1)
        if (wrong.length === 0 && first !== undefined && last !== undefined) {
            const span = monthIndex(last) - monthIndex(first) + 1
            if (span > MOST_MONTHS) {
                problems.push(
                    `${place} spans ${String(span)} months, more than ${String(MOST_MONTHS)}`
                )
            }
        }
    }
    return problems
}

let built: Promise<VaultStats | undefined> | undefined

/**
 * The stats of this build, read one time: the page, the footer link, the
 * sitemap and the resolver map ask it. A store with no stats file gives one
 * line in the build log.
 */
export function buildVaultStats(): Promise<VaultStats | undefined> {
    const read = async (): Promise<VaultStats | undefined> => {
        const stats = await readVaultStats(contentStoreFolder())
        if (stats === undefined) {
            console.warn(NO_STATS_LINE)
        }
        return stats
    }
    if (import.meta.env.DEV) {
        return read()
    }
    built ??= read()
    return built
}

/** A figure of the page: its name, its value and a line under it. */
export interface Figure {
    readonly label: string
    readonly value: string
    readonly detail: string
}

/** A row of a bar list: its label, its value as text, and its length as a share of the longest. */
export interface Bar {
    readonly label: string
    readonly value: string
    readonly share: number
}

/** The progress of a note type with a status: its done and active notes, as shares of all. */
export interface Progress {
    readonly label: string
    readonly done: number
    readonly active: number
    readonly total: number
    readonly doneShare: number
    readonly activeShare: number
}

/** What the stats page shows. */
export interface StatsPage {
    /** The day of the stats: `2031-04-01`. */
    readonly day: string
    /** The day of the stats in words: `1 April 2031`. */
    readonly measured: string
    readonly description: string
    readonly headline: readonly Figure[]
    readonly equivalents: readonly Figure[]
    /** The notes made until each month, from the first month to the last, with no month left out. */
    readonly cumulative: readonly ChartPoint[]
    readonly publishedByMonth: readonly ChartPoint[]
    /** The text alternatives of the charts over time: "no data yet" for a chart with no point. */
    readonly labels: {
        readonly cumulative: string
        readonly published: string
        readonly commits: string
    }
    readonly publishedByYear: readonly ChartPoint[]
    /** The notes created by day: the last year, and the last half year for a phone. */
    readonly year: Heatmap
    readonly halfYear: Heatmap
    /** The notes created in each month of the heat map of the year: its text alternative. */
    readonly yearByMonth: readonly ChartPoint[]
    readonly ratio: {
        readonly public: string
        readonly private: string
        readonly percentage: string
        readonly share: number
    }
    readonly noteTypes: readonly Bar[]
    readonly ages: readonly Bar[]
    /** The share of the notes younger than 6 months, in percent, as text. */
    readonly youngShare: string
    readonly progress: readonly Progress[]
    readonly coverage: string
    readonly topics: readonly { readonly label: string; readonly count: string }[]
    readonly periodic: readonly Figure[]
    readonly streak: {
        readonly current: string
        readonly longest: string
        readonly longestDays: number
    }
    readonly folders: readonly {
        readonly name: string
        readonly path: string
        readonly notes: string
        readonly words: string
        readonly growth: string
    }[]
    readonly ai: readonly Figure[]
    /** The git commits of the last 24 months, to the month of the stats. */
    readonly commits: readonly ChartPoint[]
    readonly engine: readonly Figure[]
    readonly freshness: readonly Figure[]
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const MONTH_NAMES = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December'
]

/** A count in words: `1,200`. */
function count(value: number): string {
    return Math.round(value).toLocaleString('en-US')
}

/** The short name of a month (`YYYY-MM`): `Jan 2031`. */
export function monthLabel(month: string): string {
    return `${MONTHS[Number(month.slice(5, 7)) - 1] ?? month.slice(5, 7)} ${month.slice(0, 4)}`
}

/** A size in bytes, in the unit that fits, with one decimal at most: `1.5 KB`, `50 MB`. */
export function formatBytes(bytes: number): string {
    const units = ['bytes', 'KB', 'MB', 'GB', 'TB']
    let value = bytes
    let unit = 0
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024
        unit += 1
    }
    return `${String(Math.round(value * 10) / 10)} ${units[unit] ?? 'bytes'}`
}

const DAY_MS = 24 * 60 * 60 * 1000

/** The time of a day (`YYYY-MM-DD`) at midnight UTC. */
function timeOfDay(day: string): number {
    return Date.parse(`${day}T00:00:00Z`)
}

/** The day (`YYYY-MM-DD`) of a time. */
function dayOf(time: number): string {
    return new Date(time).toISOString().slice(0, 10)
}

/** The month after a month (`YYYY-MM`). */
function nextMonth(month: string): string {
    const year = Number(month.slice(0, 4))
    const number = Number(month.slice(5, 7))
    return number === 12
        ? `${String(year + 1).padStart(4, '0')}-01`
        : `${month.slice(0, 4)}-${String(number + 1).padStart(2, '0')}`
}

/** The count of each month from `first` to `last`, with 0 for a month that the record has not. */
function monthsFrom(
    counts: ReadonlyMap<string, number>,
    first: string,
    last: string
): ChartPoint[] {
    const points: ChartPoint[] = []
    // A checked file spans `MOST_MONTHS` at most (`monthProblemsOf()`): the bound holds for any other.
    for (
        let month = first;
        month <= last && points.length < MOST_MONTHS;
        month = nextMonth(month)
    ) {
        points.push({ label: monthLabel(month), value: counts.get(month) ?? 0 })
    }
    return points
}

/** The entries of a record of counts, as a map: no key is put into an object. */
function countsOf(record: Readonly<Record<string, number>>): Map<string, number> {
    return new Map(Object.entries(record))
}

/** The count of each month of a record by month, from its first month to its last. */
function everyMonth(record: Readonly<Record<string, number>>): ChartPoint[] {
    const months = Object.keys(record).sort()
    const first = months[0]
    const last = months.at(-1)
    return first === undefined || last === undefined
        ? []
        : monthsFrom(countsOf(record), first, last)
}

/**
 * The heat map of the notes created by day: the `weeks` weeks that end on
 * the day `end`, from the Monday of the first one. A month is named over the
 * first week whose Monday is in it. A level is 0 for no note, else 1 to 4 by
 * the rank of its count among the days with notes (the quarter of them that
 * it is in), so one very busy day, such as an import, leaves the others
 * their levels.
 */
export function heatmapOf(
    createdByDay: Readonly<Record<string, number>>,
    end: string,
    weeks: number
): Heatmap {
    const counts = countsOf(createdByDay)
    const last = timeOfDay(end)
    let first = last - (weeks * 7 - 1) * DAY_MS
    // getUTCDay: 0 is Sunday; the weeks start on Monday.
    first -= ((new Date(first).getUTCDay() + 6) % 7) * DAY_MS
    const dates: string[] = []
    for (let time = first; time <= last; time += DAY_MS) {
        dates.push(dayOf(time))
    }
    const busy = dates
        .map((date) => counts.get(date) ?? 0)
        .filter((created) => created > 0)
        .sort((one, two) => one - two)
    /** The share of the days with notes that have at most this count, in quarters: 1 to 4. */
    const rankOf = (created: number): 1 | 2 | 3 | 4 => {
        const atMost = busy.filter((other) => other <= created).length
        return Math.max(1, Math.min(4, Math.ceil((atMost * 4) / busy.length))) as 1 | 2 | 3 | 4
    }
    let total = 0
    let busiest: { date: string; count: number } | undefined
    const months: { week: number; label: string }[] = []
    const days = dates.map((date, index): HeatDay => {
        const created = counts.get(date) ?? 0
        total += created
        if (created > 0 && (busiest === undefined || created > busiest.count)) {
            busiest = { date, count: created }
        }
        const week = Math.floor(index / 7)
        const weekday = index % 7
        const previous = dates[index - 7]
        if (weekday === 0 && previous !== undefined && previous.slice(5, 7) !== date.slice(5, 7)) {
            months.push({ week, label: MONTHS[Number(date.slice(5, 7)) - 1] ?? '' })
        }
        const level = created === 0 ? 0 : rankOf(created)
        return { date, count: created, level, week, weekday }
    })
    return {
        weeks: Math.ceil(dates.length / 7),
        days,
        months,
        total,
        ...(busiest === undefined ? {} : { busiest })
    }
}

/** The notes of each month of a heat map, from its first day to its last. */
function monthsOfHeatmap(heat: Heatmap): ChartPoint[] {
    const counts = new Map<string, number>()
    for (const day of heat.days) {
        const month = day.date.slice(0, 7)
        counts.set(month, (counts.get(month) ?? 0) + day.count)
    }
    const first = heat.days[0]?.date.slice(0, 7)
    const last = heat.days.at(-1)?.date.slice(0, 7)
    return first === undefined || last === undefined ? [] : monthsFrom(counts, first, last)
}

/** The rows of a bar list, each as a share of the largest value. */
function barsOf(rows: readonly { readonly label: string; readonly value: number }[]): Bar[] {
    const largest = largestOf(rows.map((row) => row.value))
    return rows.map((row) => ({
        label: row.label,
        value: count(row.value),
        share: largest === 0 ? 0 : (row.value * 100) / largest
    }))
}

/** The names of the ages of the notes, in their order. */
const AGES: readonly (readonly [
    keyof VaultStats['overall']['activity']['age_distribution'],
    string
])[] = [
    ['0-1m', 'Under 1 month'],
    ['1-6m', '1 to 6 months'],
    ['6-12m', '6 to 12 months'],
    ['1-2y', '1 to 2 years'],
    ['2y+', 'Over 2 years']
]

/** The periodic notes in their order; another kind comes after them, from A to Z. */
const PERIODS = ['daily', 'weekly', 'monthly', 'quarterly', 'yearly']

/** The first month of the commits of the last 24 months, to the month `last`. */
function monthsBefore(last: string, months: number): string {
    const index = monthIndex(last) - (months - 1)
    return `${String(Math.floor(index / 12)).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}`
}

/** The text alternative of a chart over time: its kind, then its span, or no data yet. */
function seriesLabel(
    kind: string,
    points: readonly ChartPoint[],
    span: (points: readonly ChartPoint[]) => string
): string {
    return points.length === 0 ? `${kind}: no data yet.` : `${kind}, ${span(points)}.`
}

/** A share of 100 in whole percent, as text. */
function percent(part: number, whole: number): string {
    return whole === 0 ? '0' : String(Math.round((part * 100) / whole))
}

/** What the stats page shows of these stats. */
export function statsPageOf(stats: VaultStats): StatsPage {
    const { overall, publication } = stats
    const day = stats.generated_at.slice(0, 10)
    const measured = `${String(Number(day.slice(8, 10)))} ${MONTH_NAMES[Number(day.slice(5, 7)) - 1] ?? ''} ${day.slice(0, 4)}`
    const { activity } = overall
    const streak = activity.daily_note_streak
    const year = heatmapOf(activity.created_by_day, day, 52)
    const typeEntries = Object.entries(overall.note_types)
    const notes = overall.total_notes
    const ageCounts = new Map<string, number>(Object.entries(activity.age_distribution))
    const statusOf = (status: Readonly<Record<string, number>> | undefined, key: string): number =>
        status === undefined ? 0 : (new Map(Object.entries(status)).get(key) ?? 0)
    const commitCounts = countsOf(activity.git_commits_by_month)
    const lastMonth = day.slice(0, 7)
    let made = 0
    const cumulative = everyMonth(activity.created_by_month).map((point) => {
        made += point.value
        return { label: point.label, value: made }
    })
    const publishedByMonth = everyMonth(publication.published_by_month)
    const commits = monthsFrom(commitCounts, monthsBefore(lastMonth, 24), lastMonth)
    return {
        day,
        measured,
        description: `The statistics of the notes of ${SITE_NAME} on ${measured}: ${count(notes)} notes, ${count(overall.total_words)} words and ${count(publication.published_notes_md)} published notes, how they grow and what they hold.`,
        headline: [
            {
                label: 'Notes',
                value: count(notes),
                detail: `${count(publication.published_notes_md)} published (${publication.public_ratio.percentage}%)`
            },
            {
                label: 'Words',
                value: count(overall.total_words),
                detail: `about ${count(overall.books_equivalent)} books`
            },
            {
                label: 'Internal links',
                value: count(overall.links.internal.count),
                detail: `${overall.links.internal.average} per note`
            },
            {
                label: 'Day streak',
                value: count(streak.current),
                detail: `longest: ${count(streak.longest)} days`
            }
        ],
        equivalents: [
            {
                label: 'Reading time',
                value: overall.reading_time.formatted,
                detail: 'to read every note'
            },
            {
                label: 'Words per day',
                value: count(
                    overall.total_words / Math.max(1, overall.content_age.oldest_note.days)
                ),
                detail: `since the oldest note, ${overall.content_age.oldest_note.formatted} ago`
            },
            {
                label: 'Published words',
                value: count(publication.published_words),
                detail: `about ${count(publication.books_equivalent)} books`
            },
            {
                label: 'Git commits',
                value: count(overall.size.git_commits),
                detail: 'in the history of the vault'
            }
        ],
        cumulative,
        publishedByMonth,
        labels: {
            cumulative: seriesLabel(
                'Line chart of the notes in the vault at the end of each month',
                cumulative,
                (points) =>
                    `from ${count(points[0]?.value ?? 0)} in ${points[0]?.label ?? ''} to ${count(points.at(-1)?.value ?? 0)} in ${points.at(-1)?.label ?? ''}`
            ),
            published: seriesLabel(
                'Line chart of the notes published each month',
                publishedByMonth,
                (points) =>
                    `from ${points[0]?.label ?? ''} to ${points.at(-1)?.label ?? ''}, at most ${count(largestOf(points.map((point) => point.value)))} in a month`
            ),
            commits: seriesLabel(
                'Bar chart of the git commits of each month',
                commits,
                (points) =>
                    `from ${points[0]?.label ?? ''} to ${points.at(-1)?.label ?? ''}, ${count(points.reduce((sum, point) => sum + point.value, 0))} in all`
            )
        },
        publishedByYear: Object.entries(publication.published_by_year)
            .sort(([one], [two]) => Number(one) - Number(two))
            .map(([label, value]) => ({ label, value })),
        year,
        halfYear: heatmapOf(activity.created_by_day, day, 26),
        yearByMonth: monthsOfHeatmap(year),
        ratio: {
            public: count(publication.public_ratio.public),
            private: count(publication.public_ratio.private),
            percentage: publication.public_ratio.percentage,
            share: Number(publication.public_ratio.percentage)
        },
        noteTypes: barsOf(
            typeEntries
                .map(([, type]) => ({ label: type.formatted_name, value: type.count }))
                .sort((one, two) =>
                    two.value !== one.value
                        ? two.value - one.value
                        : one.label < two.label
                          ? -1
                          : one.label > two.label
                            ? 1
                            : 0
                )
        ),
        ages: barsOf(AGES.map(([key, label]) => ({ label, value: ageCounts.get(key) ?? 0 }))),
        youngShare: percent((ageCounts.get('0-1m') ?? 0) + (ageCounts.get('1-6m') ?? 0), notes),
        progress: typeEntries
            .map(([, type]) => {
                const done = statusOf(type.status, 'done')
                const active = statusOf(type.status, 'active')
                return {
                    label: type.formatted_name,
                    done,
                    active,
                    total: type.count,
                    doneShare: type.count === 0 ? 0 : (done * 100) / type.count,
                    activeShare: type.count === 0 ? 0 : (active * 100) / type.count
                }
            })
            .filter((type) => type.done + type.active > 0)
            .sort((one, two) => two.done - one.done),
        coverage: `${count(overall.note_type_coverage.typed)} notes (${percent(overall.note_type_coverage.typed, notes)}%) have one of the ${count(typeEntries.length)} note types.`,
        topics: Object.entries(publication.topics)
            .map(([, topic]) => topic)
            .sort((one, two) => two.count - one.count)
            .map((topic) => ({ label: topic.formatted_name, count: count(topic.count) })),
        periodic: Object.entries(overall.periodic_notes)
            .sort(([one], [two]) => {
                const rank = (kind: string): number =>
                    PERIODS.includes(kind) ? PERIODS.indexOf(kind) : PERIODS.length
                return rank(one) - rank(two) || (one < two ? -1 : one > two ? 1 : 0)
            })
            .map(([kind, notes]) => ({
                label: `${kind.charAt(0).toUpperCase()}${kind.slice(1)} notes`,
                value: count(notes.count),
                detail: `about ${count(notes.average_words)} words each`
            })),
        streak: {
            current: count(streak.current),
            longest: count(streak.longest),
            longestDays: streak.longest
        },
        folders: Object.entries(overall.folders.top_folders).map(([path, folder]) => ({
            name: path.split('/').at(-1) ?? path,
            path,
            notes: count(folder.note_count),
            words: count(folder.words),
            growth: folder.growth_rate
        })),
        ai: [
            { label: 'AI skills', value: count(overall.ai.skills), detail: 'in the vault' },
            { label: 'AI agents', value: count(overall.ai.agents), detail: 'in the vault' },
            { label: 'LLM wikis', value: count(overall.ai.wikis), detail: 'in the vault' }
        ],
        commits,
        engine: [
            {
                label: 'Vault size',
                value: formatBytes(overall.size.total_bytes),
                detail: `${formatBytes(overall.size.md_files_bytes)} of Markdown`
            },
            {
                label: 'Attachments',
                value: count(overall.special_files.attachments.public),
                detail: 'public images and files'
            },
            {
                label: 'Maps of content',
                value: count(overall.mocs.count),
                detail: `${overall.mocs.average_links} links each`
            },
            {
                label: 'Tags',
                value: count(overall.tags.total),
                detail: `${overall.tags.average_per_note} per note`
            },
            {
                label: 'People notes',
                value: count(overall.people_notes.count),
                detail: `${overall.people_notes.average_links} links each`
            },
            { label: 'Tasks', value: count(overall.total_tasks), detail: 'in the notes' },
            {
                label: 'Canvases',
                value: count(overall.special_files.canvases),
                detail: 'canvas files'
            },
            {
                label: 'Templates',
                value: count(overall.special_files.templates),
                detail: 'note templates'
            }
        ],
        freshness: (
            [
                ['Last week', overall.content_age.updates.last_week],
                ['Last month', overall.content_age.updates.last_month],
                ['Last quarter', overall.content_age.updates.last_quarter],
                ['Last year', overall.content_age.updates.last_year]
            ] as const
        ).map(([label, share]) => ({
            label,
            value: count(share.count),
            detail: `${share.percentage}% of the notes`
        }))
    }
}

/**
 * The products of the ad at the end of the stats page, by the matching of
 * the ads of the notes (AD-01): the page shows a second brain in Obsidian,
 * built with the system of the Obsidian Starter Kit (`osk`). None with no
 * store catalog.
 */
export function statsAdOf(products: readonly Product[]): Product[] {
    return adProductsOf(
        {
            fileName: 'Knowledge base statistics',
            tags: ['osk', 'pkm', 'second-brain', 'systems'],
            topics: []
        },
        products
    )
}
