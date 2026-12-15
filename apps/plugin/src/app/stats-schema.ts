// The vault statistics as a file (issue 58): `stats.json`, the data of the
// stats page. The plugin computes it (`stats.ts`) and checks it against this
// schema before it writes it; the build of the stats page reads it with the
// same check. The fields and their meaning are those of the vault template
// that wrote the file before. The schema is closed: a field that it does not
// name is refused, so nothing more than these numbers leaves the vault
// (business rule 3). It imports nothing, so the site can import it.

/** A reading time: the minutes, and the same as words ("1 hour, 5 minutes"). */
export interface ReadingTime {
    readonly minutes: number
    readonly formatted: string
}

/** An age in days, and the same as words ("1 year, 2 months"). */
export interface Age {
    readonly days: number
    readonly formatted: string
}

/** The age of a note, with its date of creation (YYYY-MM-DD). */
export interface DatedAge extends Age {
    readonly date: string
}

/** A count and its share of all the notes, in percent with one decimal, as text ("12.5"). */
export interface Share {
    readonly count: number
    readonly percentage: string
}

/** A count of links and its average per note, with one decimal, as text. */
export interface LinkCount {
    readonly count: number
    readonly average: string
}

/** The figures of one note type, under the key of its name (`movies`). */
export interface NoteTypeStats {
    readonly count: number
    readonly formatted_name: string
    readonly words: number
    readonly average_words: number
    readonly average_internal_links: string
    /** The notes of the type by the year of their creation. */
    readonly created_by_year: Readonly<Record<string, number>>
    /** The notes by the kind of their status (`done`, `active`, `backlog`…), for a type with a status. */
    readonly status?: Readonly<Record<string, number>>
}

/** The figures of one kind of periodic note (`daily`, `weekly`…). */
export interface PeriodicStats {
    readonly count: number
    readonly words: number
    readonly average_words: number
    readonly internal_links: number
    readonly average_internal_links: number
    readonly books: number
    readonly reading_minutes: number
    readonly reading_hours: number
    readonly reading_time: ReadingTime
    readonly books_equivalent: string
}

/** The figures of one of the largest folders. */
export interface FolderStats {
    readonly words: number
    readonly internal_links: number
    readonly note_count: number
    readonly reading_time: ReadingTime
    readonly books_equivalent: string
    /** The notes made per month, with one decimal, as text. */
    readonly growth_rate: string
}

/** A tag with its count and its name as words. */
export interface TagCount {
    readonly count: number
    readonly formatted_name: string
}

/** A topic of the published notes. */
export interface TopicStats extends TagCount {
    /** The notes of the topic made per month, with one decimal, as text. */
    readonly growth_rate: string
}

/** The vault statistics: the content of `stats.json`. */
export interface VaultStats {
    /** The local time of the computation: `YYYY-MM-DD HH:mm:ss`. */
    readonly generated_at: string
    /** The whole vault but its system folders. A private note type gives no figure of its own. */
    readonly overall: {
        readonly total_notes: number
        readonly total_words: number
        readonly reading_time: ReadingTime
        readonly books_equivalent: number
        readonly content_age: {
            readonly average_days: Age
            readonly oldest_note: DatedAge
            readonly newest_note: DatedAge
            readonly updates: {
                readonly last_week: Share
                readonly last_month: Share
                readonly last_quarter: Share
                readonly last_year: Share
                readonly this_year: Share
            }
        }
        readonly links: { readonly internal: LinkCount; readonly external: LinkCount }
        readonly note_types: Readonly<Record<string, NoteTypeStats>>
        readonly note_type_coverage: {
            readonly typed: number
            readonly untyped: number
            readonly excluded: number
        }
        readonly periodic_notes: Readonly<Record<string, PeriodicStats>>
        readonly folders: {
            readonly count: number
            readonly top_folders: Readonly<Record<string, FolderStats>>
        }
        readonly tags: {
            readonly total: number
            readonly total_area_notes: number
            readonly notes_without_tags: Share
            readonly average_per_note: string
            readonly top_tags: Readonly<Record<string, TagCount>>
        }
        readonly mocs: { readonly count: number; readonly average_links: string }
        readonly people_notes: {
            readonly count: number
            readonly internal_links: number
            readonly average_links: string
        }
        readonly ai: { readonly skills: number; readonly agents: number; readonly wikis: number }
        readonly activity: {
            readonly created_by_month: Readonly<Record<string, number>>
            readonly created_by_day: Readonly<Record<string, number>>
            readonly age_distribution: {
                readonly '0-1m': number
                readonly '1-6m': number
                readonly '6-12m': number
                readonly '1-2y': number
                readonly '2y+': number
            }
            readonly daily_note_streak: { readonly current: number; readonly longest: number }
            readonly git_commits_by_month: Readonly<Record<string, number>>
        }
        readonly total_tasks: number
        readonly special_files: {
            readonly canvases: number
            readonly templates: number
            readonly attachments: { readonly public: number }
        }
        readonly size: {
            readonly total_bytes: number
            readonly md_files_bytes: number
            readonly attachments_bytes: number
            readonly git_commits: number
        }
    }
    /** The published notes and files, from the manifest of the content store. */
    readonly publication: {
        /** The published notes and the files that they use. */
        readonly total_published: number
        /** The published notes (Markdown files). */
        readonly published_notes_md: number
        readonly public_ratio: {
            readonly public: number
            readonly private: number
            readonly percentage: string
        }
        readonly published_words: number
        readonly reading_time: ReadingTime
        readonly books_equivalent: number
        readonly topics: Readonly<Record<string, TopicStats>>
        readonly published_by_year: Readonly<Record<string, number>>
        readonly published_by_month: Readonly<Record<string, number>>
    }
}

/** A file of the vault statistics that breaks the schema, with each break by its place. */
export class StatsBroken extends Error {
    readonly problems: readonly string[]

    constructor(problems: readonly string[]) {
        super(`the vault statistics break their schema: ${problems.slice(0, 10).join('; ')}`)
        this.name = 'StatsBroken'
        this.problems = problems
    }
}

/** One kind of value of the schema. */
type Shape =
    | { readonly kind: 'count' }
    | { readonly kind: 'number' }
    | { readonly kind: 'text' }
    | { readonly kind: 'pattern'; readonly pattern: RegExp; readonly name: string }
    | {
          readonly kind: 'object'
          readonly fields: Readonly<Record<string, Shape>>
          readonly optional?: readonly string[]
      }
    | { readonly kind: 'record'; readonly key?: Shape; readonly value: Shape }

const COUNT: Shape = { kind: 'count' }
const NUMBER: Shape = { kind: 'number' }
const TEXT: Shape = { kind: 'text' }
/** A number written with `toFixed()`: "12", "12.5", "-0.3". */
const DECIMAL: Shape = {
    kind: 'pattern',
    pattern: /^-?\d+(?:\.\d+)?$/u,
    name: 'a decimal number as text'
}
const DATE: Shape = {
    kind: 'pattern',
    pattern: /^\d{4}-\d{2}-\d{2}$/u,
    name: 'a date (YYYY-MM-DD)'
}
const MONTH: Shape = { kind: 'pattern', pattern: /^\d{4}-\d{2}$/u, name: 'a month (YYYY-MM)' }
const YEAR: Shape = { kind: 'pattern', pattern: /^-?\d+$/u, name: 'a year' }
const TIME: Shape = {
    kind: 'pattern',
    pattern: /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u,
    name: 'a time (YYYY-MM-DD HH:mm:ss)'
}

function object(fields: Record<string, Shape>, optional: readonly string[] = []): Shape {
    return { kind: 'object', fields, optional }
}

function record(value: Shape, key?: Shape): Shape {
    return key === undefined ? { kind: 'record', value } : { kind: 'record', key, value }
}

const READING_TIME = object({ minutes: NUMBER, formatted: TEXT })
const AGE = object({ days: NUMBER, formatted: TEXT })
const DATED_AGE = object({ days: NUMBER, formatted: TEXT, date: DATE })
const SHARE = object({ count: COUNT, percentage: DECIMAL })
const LINK_COUNT = object({ count: COUNT, average: DECIMAL })
const TAG_COUNT = object({ count: COUNT, formatted_name: TEXT })

const SCHEMA: Shape = object({
    generated_at: TIME,
    overall: object({
        total_notes: COUNT,
        total_words: COUNT,
        reading_time: READING_TIME,
        books_equivalent: NUMBER,
        content_age: object({
            average_days: AGE,
            oldest_note: DATED_AGE,
            newest_note: DATED_AGE,
            updates: object({
                last_week: SHARE,
                last_month: SHARE,
                last_quarter: SHARE,
                last_year: SHARE,
                this_year: SHARE
            })
        }),
        links: object({ internal: LINK_COUNT, external: LINK_COUNT }),
        note_types: record(
            object(
                {
                    count: COUNT,
                    formatted_name: TEXT,
                    words: COUNT,
                    average_words: COUNT,
                    average_internal_links: DECIMAL,
                    created_by_year: record(COUNT, YEAR),
                    status: record(COUNT)
                },
                ['status']
            )
        ),
        note_type_coverage: object({ typed: COUNT, untyped: COUNT, excluded: COUNT }),
        periodic_notes: record(
            object({
                count: COUNT,
                words: COUNT,
                average_words: COUNT,
                internal_links: COUNT,
                average_internal_links: NUMBER,
                books: NUMBER,
                reading_minutes: NUMBER,
                reading_hours: NUMBER,
                reading_time: READING_TIME,
                books_equivalent: DECIMAL
            })
        ),
        folders: object({
            count: COUNT,
            top_folders: record(
                object({
                    words: COUNT,
                    internal_links: COUNT,
                    note_count: COUNT,
                    reading_time: READING_TIME,
                    books_equivalent: DECIMAL,
                    growth_rate: DECIMAL
                })
            )
        }),
        tags: object({
            total: COUNT,
            total_area_notes: COUNT,
            notes_without_tags: SHARE,
            average_per_note: DECIMAL,
            top_tags: record(TAG_COUNT)
        }),
        mocs: object({ count: COUNT, average_links: DECIMAL }),
        people_notes: object({ count: COUNT, internal_links: COUNT, average_links: DECIMAL }),
        ai: object({ skills: COUNT, agents: COUNT, wikis: COUNT }),
        activity: object({
            created_by_month: record(COUNT, MONTH),
            created_by_day: record(COUNT, DATE),
            age_distribution: object({
                '0-1m': COUNT,
                '1-6m': COUNT,
                '6-12m': COUNT,
                '1-2y': COUNT,
                '2y+': COUNT
            }),
            daily_note_streak: object({ current: COUNT, longest: COUNT }),
            git_commits_by_month: record(COUNT, MONTH)
        }),
        total_tasks: COUNT,
        special_files: object({
            canvases: COUNT,
            templates: COUNT,
            attachments: object({ public: COUNT })
        }),
        size: object({
            total_bytes: COUNT,
            md_files_bytes: COUNT,
            attachments_bytes: COUNT,
            git_commits: COUNT
        })
    }),
    publication: object({
        total_published: COUNT,
        published_notes_md: COUNT,
        public_ratio: object({ public: COUNT, private: COUNT, percentage: DECIMAL }),
        published_words: COUNT,
        reading_time: READING_TIME,
        books_equivalent: NUMBER,
        topics: record(object({ count: COUNT, formatted_name: TEXT, growth_rate: DECIMAL })),
        published_by_year: record(COUNT, YEAR),
        published_by_month: record(COUNT, MONTH)
    })
})

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The place of a field: `overall.total_notes`. The file itself has the place `''`. */
function placeOf(at: string, key: string): string {
    return at === '' ? key : `${at}.${key}`
}

/** The breaks of `value` against `shape`, each with its place. */
function check(value: unknown, shape: Shape, at: string, problems: string[]): void {
    switch (shape.kind) {
        case 'count':
            if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
                problems.push(`${at} is not a count`)
            }
            return
        case 'number':
            if (typeof value !== 'number' || !Number.isFinite(value)) {
                problems.push(`${at} is not a number`)
            }
            return
        case 'text':
            if (typeof value !== 'string') {
                problems.push(`${at} is not a text`)
            }
            return
        case 'pattern':
            if (typeof value !== 'string' || !shape.pattern.test(value)) {
                problems.push(`${at} is not ${shape.name}`)
            }
            return
        case 'object': {
            if (!isRecord(value)) {
                problems.push(`${at === '' ? 'the stats' : at} is not an object`)
                return
            }
            // Own fields only: `in` finds the names of Object.prototype too
            // (`constructor`, `__proto__`), which would leave the vault unseen.
            for (const [key, field] of Object.entries(shape.fields)) {
                if (!Object.hasOwn(value, key)) {
                    if (shape.optional?.includes(key) !== true) {
                        problems.push(`${placeOf(at, key)} is missing`)
                    }
                    continue
                }
                check(value[key], field, placeOf(at, key), problems)
            }
            for (const key of Object.keys(value)) {
                if (!Object.hasOwn(shape.fields, key)) {
                    problems.push(`${placeOf(at, key)} is not a field of the stats`)
                }
            }
            return
        }
        case 'record': {
            if (!isRecord(value)) {
                problems.push(`${at} is not an object`)
                return
            }
            for (const [key, item] of Object.entries(value)) {
                if (shape.key?.kind === 'pattern' && !shape.key.pattern.test(key)) {
                    problems.push(`${at}.${key} is not ${shape.key.name}`)
                    continue
                }
                check(item, shape.value, `${at}.${key}`, problems)
            }
            return
        }
    }
}

/**
 * The vault statistics of this value, checked against the schema. It throws
 * `StatsBroken`, with every break by its place, when the value breaks it.
 */
export function vaultStatsFrom(value: unknown): VaultStats {
    const problems: string[] = []
    check(value, SCHEMA, '', problems)
    if (problems.length > 0) {
        throw new StatsBroken(problems)
    }
    return value as VaultStats
}

/**
 * The text of `stats.json`: the stats, checked against the schema, as JSON
 * with two spaces, as the vault template wrote it, and a last line break. It
 * throws `StatsBroken` when the stats break the schema: nothing is written.
 */
export function statsText(stats: VaultStats): string {
    // A number that JSON cannot hold becomes null in the text: check the text as it is read.
    const text = JSON.stringify(stats, null, 2)
    vaultStatsFrom(JSON.parse(text) as unknown)
    return `${text}\n`
}
