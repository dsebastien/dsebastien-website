import type { ManifestEntry } from '../publishing/manifest.ts'
import { compareCodePoints } from '../publishing/order.ts'
import { Parts, WINDOW_TURNS } from '../publishing/turns.ts'
import type { Turns } from '../publishing/turns.ts'
import type {
    FolderStats,
    NoteTypeStats,
    PeriodicStats,
    ReadingTime,
    Share,
    TagCount,
    TopicStats,
    VaultStats
} from './stats-schema.ts'

// The vault statistics (issue 58, slice A): the plugin computes `stats.json`
// itself, as the vault template of the author did before (its gathering of
// the metrics and its JSON export, with the same fields and meaning). The
// published notes come from the manifest of the content store; the note
// types from the API of the Obsidian Starter Kit plugin; the commits from git
// in the vault. It imports no Obsidian: the plugin gives the source. Without
// the note types or git there are no stats at all, never a part of them
// (business rule 23: the technical text goes to the console). The aggregates
// count every note, but the figures of a private note type never leave the
// vault, and its folder is no folder of the stats.

/** The name of the file of the stats, in the folder of the plugin in the vault. */
export const STATS_FILE = 'stats.json'

/** Average reading speed, in words per minute. */
const WORDS_PER_MINUTE = 250
/** Average length of a book, in words. */
const WORDS_PER_BOOK = 90000

/** The note types of the business of the author: left out of the note type figures. */
const EXCLUDED_NOTE_TYPES_PATTERN = /developassion|knowii/iu

/** The tags of the note types that the stats look for. */
export const TYPE_TAGS = {
    permanentNote: 'type/permanent_note',
    person: 'type/person',
    voiceNote: 'type/voice_note',
    mapOfContent: 'type/map/moc',
    prompt: 'type/ai/prompt',
    periodicNote: 'type/periodic_note'
} as const

/** Type tags that are no topic, even when no note type of the Starter Kit has them. */
const EXTRA_TYPE_TAGS = ['type/private', 'type/ai_agent']

/** Notes of these types never leave the vault: their figures are not in the stats. */
export const PRIVATE_TYPE_TAGS: readonly string[] = [
    'type/contact',
    'type/private',
    'type/personal',
    'type/meeting'
]

/** Tags of the job of a person: no topic. */
export const JOB_ROLE_TAGS: readonly string[] = [
    'author',
    'writer',
    'professor',
    'salesman',
    'motivational_speaker',
    'memorist',
    'statesman',
    'poet',
    'businessman',
    'entrepreneur',
    'philosopher',
    'journalist',
    'indie_hacker',
    'solopreneur'
]

/** System and tooling folders: out of every figure. */
const SYSTEM_FOLDERS = [
    '.git',
    '.obsidian',
    '.claude',
    '.history',
    '.beads',
    '.trash',
    '.smart-env',
    '.stfolder',
    '.stversions',
    '.vaultexplorer'
]

/** The folder of the skills of Claude Code: one skill per folder with a `SKILL.md`. */
const SKILLS_FOLDER = '.claude/skills'
/** An agent is a folder with this file, in a folder named `AGENTS_FOLDER`. */
const AGENT_FILE = 'SOUL.md'
const AGENTS_FOLDER = 'Agents'
/** A wiki is a folder in a folder of this name next to the folder of the agents. */
const WIKIS_FOLDER = 'Wikis'

/** A file or a folder of the vault, as Obsidian holds it. The root folder is not one. */
export interface StatsEntry {
    readonly path: string
    readonly folder: boolean
    /** Bytes; 0 for a folder. */
    readonly size: number
    /** Milliseconds since 1970. */
    readonly ctime: number
    readonly mtime: number
}

/** What the metadata cache of Obsidian holds of a note. */
export interface NoteMetadata {
    readonly frontmatter?: Readonly<Record<string, unknown>> | undefined
    /** The link paths of the links of the note, as written. */
    readonly links: readonly string[]
    /** The number of its embeds. */
    readonly embeds: number
    /** The number of its tasks. */
    readonly tasks: number
}

/** What the stats read of the vault: the plugin gives it from Obsidian, a test from invented notes. */
export interface StatsSource {
    now(): Date
    /** Every file and folder that Obsidian holds, the hidden folders not. */
    entries(): readonly StatsEntry[]
    /** The text of a note. */
    read(path: string): Promise<string>
    metadata(path: string): NoteMetadata | undefined
    /** The answer of `listNoteTypes` of the API of the Starter Kit. It throws when the API is missing. */
    noteTypes(): Promise<unknown>
    /** The answer of `getNoteTypeStatus`. It throws when the API is missing. */
    noteTypeStatus(id: string): Promise<unknown>
    /** The answer of `recognizeNoteType`. It throws when the API is missing. */
    recognize(path: string): Promise<unknown>
    /**
     * The standard output of git with these arguments in the vault. It
     * throws when git fails; `signal` stops git.
     */
    git(args: readonly string[], signal?: AbortSignal): Promise<string>
    /** The folders in a hidden folder of the vault, by their vault paths; none when it does not exist. */
    hiddenFolders(folder: string): Promise<readonly string[]>
    /** True when this file of a hidden folder exists. */
    hiddenExists(path: string): Promise<boolean>
    /** The folder of the templates of Templater, when it has one. */
    templatesFolder(): string | undefined
}

/** A computation that was stopped: an action of the author goes first. No failure: nothing is shown. */
export class StatsStopped extends Error {
    constructor() {
        super('the stats were stopped: an action of the author goes first')
        this.name = 'StatsStopped'
    }
}

/** The vault paths of the published notes and canvases of a manifest, and of the files that they use. */
export function publishedPaths(manifest: ReadonlyMap<string, ManifestEntry>): Set<string> {
    const paths = new Set<string>()
    for (const entry of manifest.values()) {
        if (entry.state !== 'published') {
            continue
        }
        paths.add(entry.path)
        for (const attachment of entry.attachments) {
            paths.add(attachment.path)
        }
    }
    return paths
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The status definition of a note type in the Starter Kit. */
interface StatusDefinition {
    readonly property: string
    readonly values: readonly {
        readonly value: unknown
        readonly done: boolean
        readonly outcome: unknown
        readonly role: unknown
    }[]
}

/** A note type of the Starter Kit, as the stats use it. */
interface StatsNoteType {
    readonly id: string
    readonly name: string
    readonly tags: readonly string[]
    /** Its folder, up to the first `{{date}}` placeholder. */
    readonly folder: string | undefined
    readonly status: StatusDefinition | undefined
    /** `daily`, `weekly`… for a periodic note type. */
    readonly periodic: string | undefined
    readonly excluded: boolean
    readonly private: boolean
}

/** The folder of a type, up to the first placeholder (`Journal/{{date:YYYY}}` gives `Journal`). */
function typeRootFolder(folder: unknown): string | undefined {
    if (typeof folder !== 'string' || folder === '') {
        return undefined
    }
    const parts: string[] = []
    for (const part of folder.split('/')) {
        if (part.includes('{{')) {
            break
        }
        parts.push(part)
    }
    return parts.length > 0 ? parts.join('/') : undefined
}

function statusOf(answer: unknown): StatusDefinition | undefined {
    if (!isRecord(answer) || answer['success'] !== true) {
        return undefined
    }
    const data = answer['data']
    // A type with no status definition: `{"success": true, "data": null}`, as
    // the template read it (`status?.success ? status.data : null`).
    if (data === null || data === undefined) {
        return undefined
    }
    if (!isRecord(data) || typeof data['property'] !== 'string' || !Array.isArray(data['values'])) {
        throw new Error('the Obsidian Starter Kit plugin gave a status that the stats cannot read')
    }
    return {
        property: data['property'],
        values: data['values'].filter(isRecord).map((value) => ({
            value: value['value'],
            done: value['done'] === true,
            outcome: value['outcome'],
            role: value['role']
        }))
    }
}

/** The note types of the Starter Kit. It throws when its API gives none, and `stop` after each answer. */
async function noteTypesOf(source: StatsSource, stop: () => void): Promise<StatsNoteType[]> {
    const answer = await source.noteTypes()
    stop()
    const data = isRecord(answer) && answer['success'] === true ? answer['data'] : undefined
    if (!Array.isArray(data) || data.length === 0) {
        throw new Error('the Obsidian Starter Kit plugin gave no note types')
    }
    const types: StatsNoteType[] = []
    for (const item of data) {
        if (!isRecord(item) || typeof item['id'] !== 'string' || typeof item['name'] !== 'string') {
            throw new Error(
                'the Obsidian Starter Kit plugin gave a note type that the stats cannot read'
            )
        }
        const id = item['id']
        const name = item['name']
        const tags = (Array.isArray(item['tags']) ? item['tags'] : []).filter(
            (tag): tag is string => typeof tag === 'string' && tag.startsWith('type/')
        )
        const description = typeof item['description'] === 'string' ? item['description'] : ''
        const periodic = tags.find((tag) =>
            new RegExp(`^${TYPE_TAGS.periodicNote}/\\w+$`, 'u').test(tag)
        )
        types.push({
            id,
            name,
            tags,
            folder: typeRootFolder(item['associatedFolder']),
            status: item['status'] ? statusOf(await statusAnswer(source, id, stop)) : undefined,
            periodic: periodic?.split('/').pop(),
            excluded: EXCLUDED_NOTE_TYPES_PATTERN.test(`${name} ${description}`),
            private: tags.some((tag) =>
                PRIVATE_TYPE_TAGS.some((tag2) => tag === tag2 || tag.startsWith(`${tag2}/`))
            )
        })
    }
    return types
}

/** The answer of the Starter Kit for the status of a note type, then the check of a stop. */
async function statusAnswer(source: StatsSource, id: string, stop: () => void): Promise<unknown> {
    const answer = await source.noteTypeStatus(id)
    stop()
    return answer
}

/** The bucket of a status value: `done`, `abandoned`, `active`, `backlog`… or `other`, `unset`. */
function statusBucket(definition: StatusDefinition, value: unknown): string {
    const known = definition.values.find((one) => one.value === value)
    if (known === undefined) {
        return value ? 'other' : 'unset'
    }
    if (known.done) {
        return known.outcome === 'failure' ? 'abandoned' : 'done'
    }
    return typeof known.role === 'string' && known.role !== '' ? known.role : 'other'
}

function isUnderFolder(path: string, folder: string): boolean {
    return path === folder || path.startsWith(`${folder}/`)
}

function isSystemPath(path: string): boolean {
    return SYSTEM_FOLDERS.some((folder) => isUnderFolder(path, folder))
}

/** The folder of a path, as Obsidian names it: `/` for the root. */
function parentOf(path: string): string {
    const slash = path.lastIndexOf('/')
    return slash === -1 ? '/' : path.slice(0, slash)
}

function nameOf(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1)
}

/** The extension of a file, as Obsidian gives it, and its name without it. */
function extensionOf(path: string): { extension: string; basename: string } {
    const name = nameOf(path)
    const dot = name.lastIndexOf('.')
    return dot === -1
        ? { extension: '', basename: name }
        : { extension: name.slice(dot + 1), basename: name.slice(0, dot) }
}

function countWords(text: string): number {
    return text.match(/\b\w+\b/gu)?.length ?? 0
}

function isExternal(link: string): boolean {
    return link.startsWith('http')
}

/** The internal links of a note: its links and embeds, but the links to a web address. */
function internalLinks(metadata: NoteMetadata | undefined): number {
    if (metadata === undefined) {
        return 0
    }
    return metadata.links.length + metadata.embeds - metadata.links.filter(isExternal).length
}

// The dates, as moment.js reads and counts them in the template: local time.

const DAY = 24 * 60 * 60 * 1000

/** The days from `earlier` to `later`, cut toward zero, on the local calendar (moment `diff(…, 'days')`). */
function daysBetween(later: Date, earlier: Date): number {
    const local = (date: Date): number => date.getTime() - date.getTimezoneOffset() * 60 * 1000
    return Math.trunc((local(later) - local(earlier)) / DAY) || 0
}

function isValidDate(date: Date): boolean {
    return !Number.isNaN(date.getTime())
}

/** A local date of these parts, when they make a real date. */
function localDate(
    year: number,
    month: number,
    day: number,
    hour = 0,
    minute = 0,
    second = 0,
    ms = 0
): Date | undefined {
    const date = new Date(year, month - 1, day, hour, minute, second, ms)
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
        ? date
        : undefined
}

const ISO_DATE =
    /^(\d{4})-(\d{2})(?:-(\d{2}))?(?:[T ](\d{2})(?::?(\d{2})(?::?(\d{2})(?:[.,](\d+))?)?)?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/u

/**
 * The date of a property, as moment.js reads it: an ISO 8601 text in local
 * time unless it names a zone, a number of milliseconds, else what the
 * `Date` of JavaScript reads. `undefined` when it is no date.
 */
function dateOf(value: unknown): Date | undefined {
    if (value instanceof Date) {
        return isValidDate(value) ? value : undefined
    }
    if (typeof value === 'number') {
        const date = new Date(value)
        return isValidDate(date) ? date : undefined
    }
    if (typeof value !== 'string') {
        return undefined
    }
    const iso = ISO_DATE.exec(value.trim())
    if (iso === null) {
        const date = new Date(value)
        return isValidDate(date) ? date : undefined
    }
    const [, year, month, day, hour, minute, second, fraction, zone] = iso
    const ms = fraction === undefined ? 0 : Math.round(Number(`0.${fraction}`) * 1000)
    const local = localDate(
        Number(year),
        Number(month),
        day === undefined ? 1 : Number(day),
        Number(hour ?? 0),
        Number(minute ?? 0),
        Number(second ?? 0),
        ms
    )
    if (local === undefined || Number(hour ?? 0) > 23 || Number(minute ?? 0) > 59) {
        return undefined
    }
    if (zone === undefined) {
        return local
    }
    const utc = Date.UTC(
        Number(year),
        Number(month) - 1,
        day === undefined ? 1 : Number(day),
        Number(hour ?? 0),
        Number(minute ?? 0),
        Number(second ?? 0),
        ms
    )
    if (zone === 'Z') {
        return new Date(utc)
    }
    const sign = zone.startsWith('-') ? -1 : 1
    const digits = zone.slice(1).replace(':', '')
    const offset = Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2) || '0')
    return new Date(utc - sign * offset * 60 * 1000)
}

function pad(value: number, length = 2): string {
    return String(value).padStart(length, '0')
}

function monthText(date: Date): string {
    return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}`
}

function dayText(date: Date): string {
    return `${monthText(date)}-${pad(date.getDate())}`
}

function timeText(date: Date): string {
    return `${dayText(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** The local date of a daily note name (`YYYY-MM-DD`, strict), when it is one. */
function dailyDate(name: string): Date | undefined {
    const parts = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(name)
    return parts === null
        ? undefined
        : localDate(Number(parts[1]), Number(parts[2]), Number(parts[3]))
}

// The texts of the template.

function plural(count: number, word: string): string {
    return `${String(count)} ${word}${count === 1 ? '' : 's'}`
}

/** A reading time as words: "1 hour, 5 minutes", "12 minutes". */
function readingTimeText(minutes: number): string {
    if (!minutes) {
        return '0 minutes'
    }
    const hours = Math.floor(minutes / 60)
    const rest = Math.round(minutes % 60)
    return hours > 0
        ? `${plural(hours, 'hour')}, ${plural(rest, 'minute')}`
        : plural(rest, 'minute')
}

function readingTime(minutes: number): ReadingTime {
    return { minutes, formatted: readingTimeText(minutes) }
}

/** An age as words: "1 year, 2 months, 3 days". */
function ageText(days: number): string {
    if (!days || !Number.isFinite(days) || days < 1) {
        return '0 days'
    }
    const years = Math.floor(days / 365)
    const months = Math.floor((days % 365) / 30)
    const rest = Math.floor(days % 30)
    const parts: string[] = []
    if (years > 0) {
        parts.push(plural(years, 'year'))
    }
    if (months > 0) {
        parts.push(plural(months, 'month'))
    }
    if (rest > 0) {
        parts.push(plural(rest, 'day'))
    }
    return parts.join(', ')
}

/** A tag as words: `veg/roots` gives "Roots Veg". */
function tagName(tag: string): string {
    return tag
        .split('/')
        .reverse()
        .map((part) => part.replace(/_/gu, ' ').replace(/#/gu, ''))
        .map((part) => part.replace(/\b\w/gu, (letter) => letter.toUpperCase()))
        .join(' ')
}

/** A ratio with one decimal, as text; "0.0" when there is nothing to divide by. */
function ratioText(part: number, whole: number, digits = 1): string {
    return whole === 0 ? (0).toFixed(digits) : (part / whole).toFixed(digits)
}

function shareOf(count: number, whole: number): Share {
    return { count, percentage: ratioText(count * 100, whole) }
}

/** The notes made per month since the oldest of these dates, with one decimal, as text. */
function growthPerMonth(dates: readonly Date[], now: Date): string {
    const oldest = Math.min(...dates.map((date) => date.getTime()))
    const days = daysBetween(now, new Date(oldest)) || 1
    return ((dates.length / days) * 30).toFixed(1)
}

function add(counts: Map<string, number>, key: string, by = 1): void {
    counts.set(key, (counts.get(key) ?? 0) + by)
}

function push<T>(lists: Map<string, T[]>, key: string, item: T): void {
    const list = lists.get(key)
    if (list === undefined) {
        lists.set(key, [item])
    } else {
        list.push(item)
    }
}

/** The counts of a map, sorted by their keys (months, days): the order of a calendar. */
function sortedCounts(counts: ReadonlyMap<string, number>): Record<string, number> {
    return Object.fromEntries([...counts].sort(([one], [two]) => compareCodePoints(one, two)))
}

/** The entries with the largest counts first, the first seen first among equals. */
function largest<T>(entries: readonly (readonly [string, T])[], count: (item: T) => number) {
    return [...entries].sort(([, one], [, two]) => count(two) - count(one))
}

/** The number of commits of the vault, and the number per month. It throws when git fails. */
async function commitsOf(
    source: StatsSource,
    stop: () => void,
    signal: AbortSignal | undefined
): Promise<{ total: number; byMonth: Record<string, number> }> {
    const count = await source.git(['rev-list', '--count', 'HEAD'], signal)
    stop()
    const total = Number.parseInt(count.trim(), 10)
    const log = await source.git(['log', '--date=format:%Y-%m', '--format=%ad'], signal)
    stop()
    const months = new Map<string, number>()
    for (const line of log.trim().split('\n')) {
        const month = line.trim()
        if (/^\d{4}-\d{2}$/u.test(month)) {
            add(months, month)
        }
    }
    return {
        total: Number.isSafeInteger(total) && total > 0 ? total : 0,
        byMonth: sortedCounts(months)
    }
}

/** The skills of Claude Code, the agents and the wikis of the vault. */
async function aiAssetsOf(
    source: StatsSource,
    entries: readonly StatsEntry[],
    stop: () => void
): Promise<{ skills: number; agents: number; wikis: number }> {
    let skills = 0
    const skillFolders = await source.hiddenFolders(SKILLS_FOLDER)
    stop()
    for (const folder of skillFolders) {
        const exists = await source.hiddenExists(`${folder}/SKILL.md`)
        stop()
        if (exists) {
            skills += 1
        }
    }
    const agents = new Set<string>()
    for (const entry of entries) {
        if (!entry.folder && nameOf(entry.path) === AGENT_FILE) {
            const agent = parentOf(entry.path)
            if (agent !== '/' && nameOf(parentOf(agent)) === AGENTS_FOLDER) {
                agents.add(agent)
            }
        }
    }
    // The folders that hold the folder of the agents.
    const homes = new Set(
        [...entries]
            .filter((entry) => entry.folder && nameOf(entry.path) === AGENTS_FOLDER)
            .map((entry) => parentOf(entry.path))
    )
    const wikis = entries.filter((entry) => {
        if (!entry.folder) {
            return false
        }
        const parent = parentOf(entry.path)
        return parent !== '/' && nameOf(parent) === WIKIS_FOLDER && homes.has(parentOf(parent))
    }).length
    return { skills, agents: agents.size, wikis }
}

/** The figures of one note type while the notes are counted. */
interface TypeTally {
    count: number
    words: number
    internal_links: number
    readonly created_by_year: Map<string, number>
    readonly status: Map<string, number> | undefined
}

/** The figures of one kind of periodic note while the notes are counted. */
interface PeriodicTally {
    count: number
    words: number
    internal_links: number
}

/** The figures of one folder while the notes are counted. */
interface FolderTally {
    words: number
    internal_links: number
    note_count: number
}

/** What the stats read of the content store. */
export interface StatsSite {
    /** The published paths of the manifest (`publishedPaths()`). */
    readonly published: ReadonlySet<string>
    /** The deny list of the configuration of the content store. */
    readonly denyList: readonly string[]
}

/**
 * The vault statistics of the vault of `source`, with the published paths
 * and the deny list of the content store. It throws when the Starter Kit or
 * git gives no answer, and `StatsStopped` once `signal` is aborted, after
 * any answer that it waits for: never a part of the stats.
 */
export async function vaultStats(
    source: StatsSource,
    { published, denyList }: StatsSite,
    signal?: AbortSignal,
    turns: Turns = WINDOW_TURNS
): Promise<VaultStats> {
    const stop = (): void => {
        if (signal?.aborted === true) {
            throw new StatsStopped()
        }
    }
    stop()
    const now = source.now()
    const allNoteTypes = await noteTypesOf(source, stop)
    const noteTypes = allNoteTypes.filter((type) => !type.excluded)
    const noteTypesById = new Map(noteTypes.map((type) => [type.id, type]))
    const typeTags = new Set([...allNoteTypes.flatMap((type) => type.tags), ...EXTRA_TYPE_TAGS])
    const excludedTopics = new Set([...typeTags, ...JOB_ROLE_TAGS])
    const withTag = (tag: string): StatsNoteType[] =>
        noteTypes.filter((type) => type.tags.includes(tag))

    // The folders of the content that the folder figures leave out: the
    // private, periodic and prompt types, the excluded types (unless a
    // tracked type shares their folder), and every family of templates next
    // to the folder of Templater.
    const templates = source.templatesFolder()
    const excludedFolders = [
        ...new Set(
            [
                ...SYSTEM_FOLDERS,
                ...allNoteTypes
                    .filter(
                        (type) =>
                            type.private ||
                            type.periodic !== undefined ||
                            type.tags.includes(TYPE_TAGS.prompt)
                    )
                    .map((type) => type.folder),
                ...allNoteTypes
                    .filter(
                        (type) =>
                            type.excluded &&
                            !noteTypes.some((other) => other.folder === type.folder)
                    )
                    .map((type) => type.folder),
                templates === undefined || templates === ''
                    ? undefined
                    : templates.split('/').slice(0, -1).join('/') || templates
            ].filter((folder): folder is string => folder !== undefined && folder !== '')
        )
    ]
    const isExcludedFolder = (folder: string): boolean =>
        excludedFolders.some((excluded) => folder.startsWith(excluded))
    const areasFolder = withTag(TYPE_TAGS.permanentNote)[0]?.folder?.split('/')[0] || undefined
    const peopleFolders = withTag(TYPE_TAGS.person).flatMap((type) => type.folder ?? [])
    const voiceNoteFolders = withTag(TYPE_TAGS.voiceNote).flatMap((type) => type.folder ?? [])

    const entries = source
        .entries()
        .filter((entry) => !isSystemPath(entry.path))
        .sort((one, two) => compareCodePoints(one.path, two.path))
    const notes = entries.filter(
        (entry) => !entry.folder && extensionOf(entry.path).extension === 'md'
    )
    if (notes.length === 0) {
        throw new Error('the vault has no note')
    }
    const commits = await commitsOf(source, stop, signal)
    const ai = await aiAssetsOf(source, entries, stop)

    // The files: sizes, kinds and folders.
    const folders = new Set<string>()
    let totalBytes = 0
    let markdownBytes = 0
    let attachmentBytes = 0
    let canvases = 0
    let templateFiles = 0
    let publicAttachments = 0
    for (const entry of entries) {
        const parent = parentOf(entry.path)
        if (!isExcludedFolder(parent)) {
            folders.add(parent)
        }
        if (entry.folder) {
            continue
        }
        totalBytes += entry.size
        const { extension, basename } = extensionOf(entry.path)
        if (extension === 'canvas') {
            canvases += 1
        } else if (basename.startsWith('TPL ')) {
            templateFiles += 1
        } else if (extension === 'md') {
            markdownBytes += entry.size
        } else if (extension !== '') {
            attachmentBytes += entry.size
            if (published.has(entry.path)) {
                publicAttachments += 1
            }
        }
    }

    // The notes.
    const periodic = new Map<string, PeriodicTally>()
    for (const type of noteTypes) {
        if (type.periodic !== undefined && !periodic.has(type.periodic)) {
            periodic.set(type.periodic, { count: 0, words: 0, internal_links: 0 })
        }
    }
    const typeTallies = new Map<string, { type: StatsNoteType; tally: TypeTally }>()
    const coverage = { typed: 0, untyped: 0, excluded: 0 }
    const folderTallies = new Map<string, FolderTally>()
    /** The folders with a published note: only they can be top folders. */
    const publishedFolders = new Set<string>()
    const folderDates = new Map<string, Date[]>()
    const topicDates = new Map<string, Date[]>()
    const tagUsage = new Map<string, number>()
    const publishedTopics = new Map<string, number>()
    const publishedByYear = new Map<string, number>()
    const publishedByMonth = new Map<string, number>()
    const createdByMonth = new Map<string, number>()
    const createdByDay = new Map<string, number>()
    const ages = { '0-1m': 0, '1-6m': 0, '6-12m': 0, '1-2y': 0, '2y+': 0 }
    const updates = { last_week: 0, last_month: 0, last_quarter: 0, last_year: 0 }
    const dailyNames: string[] = []
    let totalWords = 0
    let publishedNotes = 0
    let publishedWords = 0
    let editedThisYear = 0
    let internal = 0
    let external = 0
    let tasks = 0
    let mocs = 0
    let mocLinks = 0
    let people = 0
    let peopleLinks = 0
    let totalDays = 0
    let oldest: { days: number; date: Date | undefined } = { days: 0, date: undefined }
    let newest: { days: number; date: Date | undefined } = { days: Infinity, date: undefined }
    let areaNotes = 0
    let areaNotesWithoutTags = 0
    let areaTagUsages = 0
    const parts = new Parts(turns)
    for (const note of notes) {
        stop()
        const text = await source.read(note.path)
        stop()
        const words = countWords(text)
        totalWords += words
        const metadata = source.metadata(note.path)
        const frontmatter = metadata?.frontmatter
        const tags = Array.isArray(frontmatter?.['tags'])
            ? (frontmatter['tags'] as unknown[]).filter(
                  (tag): tag is string => typeof tag === 'string'
              )
            : []
        const folder = parentOf(note.path)
        const recognized = await source.recognize(note.path)
        stop()
        const data =
            isRecord(recognized) && recognized['success'] === true ? recognized['data'] : undefined
        const id = isRecord(data) && typeof data['id'] === 'string' ? data['id'] : undefined
        const noteType = id === undefined ? undefined : noteTypesById.get(id)
        const excluded = id !== undefined && noteType === undefined
        const links = internalLinks(metadata)
        // A missing or broken date of creation falls back to the time of creation of the file.
        const property = frontmatter?.['created']
        const created = (property ? dateOf(property) : undefined) ?? new Date(note.ctime)
        const modified = new Date(note.mtime)

        if (published.has(note.path)) {
            publishedFolders.add(folder)
            publishedNotes += 1
            publishedWords += words
            add(publishedByYear, String(created.getFullYear()))
            add(publishedByMonth, monthText(created))
            for (const tag of tags) {
                add(publishedTopics, tag)
            }
        }
        if (modified.getFullYear() === now.getFullYear()) {
            editedThisYear += 1
        }
        if (noteType?.periodic !== undefined) {
            const tally = periodic.get(noteType.periodic)
            if (tally !== undefined) {
                tally.count += 1
                tally.words += words
                tally.internal_links += links
            }
            if (noteType.periodic === 'daily') {
                dailyNames.push(extensionOf(note.path).basename)
            }
        }
        const markdownExternal = (metadata?.links ?? []).filter(isExternal).length
        const rawAddresses = text.match(/(?<![[(])(https?:\/\/[^\s)]+)/gu)?.length ?? 0
        internal += links
        external += markdownExternal + rawAddresses
        for (const tag of tags) {
            add(tagUsage, tag)
        }
        if (noteType?.tags.includes(TYPE_TAGS.mapOfContent) === true) {
            mocs += 1
            mocLinks += (metadata?.links.length ?? 0) + (metadata?.embeds ?? 0)
        }
        tasks += metadata?.tasks ?? 0
        if (noteType?.tags.includes(TYPE_TAGS.person) === true) {
            people += 1
            peopleLinks += links
        }
        if (noteType !== undefined) {
            coverage.typed += 1
            let entry = typeTallies.get(noteType.id)
            if (entry === undefined) {
                entry = {
                    type: noteType,
                    tally: {
                        count: 0,
                        words: 0,
                        internal_links: 0,
                        created_by_year: new Map(),
                        status: noteType.status === undefined ? undefined : new Map()
                    }
                }
                typeTallies.set(noteType.id, entry)
            }
            const { tally } = entry
            tally.count += 1
            tally.words += words
            tally.internal_links += links
            add(tally.created_by_year, String(created.getFullYear()))
            if (tally.status !== undefined && noteType.status !== undefined) {
                const value = frontmatter?.[noteType.status.property]
                add(
                    tally.status,
                    statusBucket(noteType.status, Array.isArray(value) ? value[0] : value)
                )
            }
        } else if (excluded) {
            coverage.excluded += 1
        } else {
            coverage.untyped += 1
        }
        const age = daysBetween(now, created)
        totalDays += age
        add(createdByMonth, monthText(created))
        if (age >= 0 && age <= 365) {
            add(createdByDay, dayText(created))
        }
        if (age <= 30) {
            ages['0-1m'] += 1
        } else if (age <= 180) {
            ages['1-6m'] += 1
        } else if (age <= 365) {
            ages['6-12m'] += 1
        } else if (age <= 730) {
            ages['1-2y'] += 1
        } else {
            ages['2y+'] += 1
        }
        if (age > oldest.days) {
            oldest = { days: age, date: created }
        }
        if (age < newest.days) {
            newest = { days: age, date: created }
        }
        if (!isExcludedFolder(folder)) {
            const tally = folderTallies.get(folder) ?? {
                words: 0,
                internal_links: 0,
                note_count: 0
            }
            folderTallies.set(folder, tally)
            tally.words += words
            tally.internal_links += links
            tally.note_count += 1
            push(folderDates, folder, created)
        }
        for (const tag of tags) {
            push(topicDates, tag, created)
        }
        const sinceChange = daysBetween(now, modified)
        updates.last_week += sinceChange <= 7 ? 1 : 0
        updates.last_month += sinceChange <= 30 ? 1 : 0
        updates.last_quarter += sinceChange <= 90 ? 1 : 0
        updates.last_year += sinceChange <= 365 ? 1 : 0
        if (areasFolder !== undefined && isUnderFolder(note.path, areasFolder)) {
            areaNotes += 1
            areaNotesWithoutTags += tags.length === 0 ? 1 : 0
            areaTagUsages += tags.length
        }
        await parts.item()
    }
    stop()

    const totalNotes = notes.length
    const averageDays = Math.round(totalDays / totalNotes)

    // The note types, the largest first, but the private ones.
    const noteTypeStats: Record<string, NoteTypeStats> = {}
    for (const [, { type, tally }] of largest([...typeTallies], (entry) => entry.tally.count)) {
        if (type.private) {
            continue
        }
        const key = type.name
            .toLowerCase()
            .replace(/[^a-z0-9]+/gu, '_')
            .replace(/^_|_$/gu, '')
        noteTypeStats[key] = {
            count: tally.count,
            formatted_name: type.name,
            words: tally.words,
            average_words: Math.round(tally.words / tally.count),
            average_internal_links: ratioText(tally.internal_links, tally.count),
            created_by_year: Object.fromEntries(tally.created_by_year),
            ...(tally.status === undefined ? {} : { status: Object.fromEntries(tally.status) })
        }
    }

    const periodicStats: Record<string, PeriodicStats> = {}
    for (const [period, tally] of periodic) {
        const readingMinutes = tally.words / WORDS_PER_MINUTE
        periodicStats[period] = {
            count: tally.count,
            words: tally.words,
            average_words: tally.count > 0 ? Math.round(tally.words / tally.count) : 0,
            internal_links: tally.internal_links,
            average_internal_links: tally.count > 0 ? tally.internal_links / tally.count : 0,
            books: tally.words / WORDS_PER_BOOK,
            reading_minutes: readingMinutes,
            reading_hours: readingMinutes / 60,
            reading_time: readingTime(readingMinutes),
            books_equivalent: (tally.words / WORDS_PER_BOOK).toFixed(2)
        }
    }

    // The largest folders of the areas, but the folders of the people and of
    // the voice notes. A top folder is a folder of the site: it has a
    // published note and is not under the deny list (decision of the author
    // of 2026-12-15); its count stays the count of all its notes.
    const topFolders: Record<string, FolderStats> = {}
    const areaFolders = [...folderTallies].filter(
        ([folder]) =>
            areasFolder !== undefined &&
            folder.startsWith(`${areasFolder}/`) &&
            publishedFolders.has(folder) &&
            !denyList.some((denied) => isUnderFolder(folder, denied)) &&
            ![...peopleFolders, ...voiceNoteFolders].some((other) => isUnderFolder(folder, other))
    )
    for (const [folder, tally] of largest(areaFolders, (one) => one.note_count).slice(0, 12)) {
        const minutes = Math.round(tally.words / WORDS_PER_MINUTE)
        topFolders[folder] = {
            words: tally.words,
            internal_links: tally.internal_links,
            note_count: tally.note_count,
            reading_time: readingTime(minutes),
            books_equivalent: (tally.words / WORDS_PER_BOOK).toFixed(2),
            growth_rate: growthPerMonth(folderDates.get(folder) ?? [], now)
        }
    }

    // The tags most used in the vault that a published note has, but the type and zone tags and the job roles.
    const topTags: Record<string, TagCount> = {}
    const usedTags = largest(
        [...tagUsage].filter(
            ([tag]) =>
                !tag.startsWith('type/') && !tag.startsWith('zone/') && !excludedTopics.has(tag)
        ),
        (count) => count
    ).slice(0, 25)
    for (const [tag, count] of largest(
        usedTags.filter(([tag]) => publishedTopics.has(tag)),
        (one) => one
    ).slice(0, 20)) {
        topTags[tag] = { count, formatted_name: tagName(tag) }
    }

    // The topics of the published notes: top-level tags, but the type tags and the job roles.
    const topics: Record<string, TopicStats> = {}
    const shownTopics = [...publishedTopics].filter(
        ([topic]) => !excludedTopics.has(topic) && !topic.includes('/')
    )
    for (const [topic, count] of largest(shownTopics, (one) => one).slice(0, 25)) {
        const dates = topicDates.get(topic)
        topics[topic] = {
            count,
            formatted_name: tagName(topic),
            growth_rate: dates === undefined ? '0' : growthPerMonth(dates, now)
        }
    }

    return {
        generated_at: timeText(now),
        overall: {
            total_notes: totalNotes,
            total_words: totalWords,
            reading_time: readingTime(totalWords / WORDS_PER_MINUTE),
            books_equivalent: totalWords / WORDS_PER_BOOK,
            content_age: {
                average_days: { days: averageDays, formatted: ageText(averageDays) },
                oldest_note: {
                    days: oldest.days,
                    formatted: ageText(oldest.days),
                    date: dayText(oldest.date ?? now)
                },
                newest_note: {
                    days: newest.days,
                    formatted: ageText(newest.days),
                    date: dayText(newest.date ?? now)
                },
                updates: {
                    last_week: shareOf(updates.last_week, totalNotes),
                    last_month: shareOf(updates.last_month, totalNotes),
                    last_quarter: shareOf(updates.last_quarter, totalNotes),
                    last_year: shareOf(updates.last_year, totalNotes),
                    this_year: shareOf(editedThisYear, totalNotes)
                }
            },
            links: {
                internal: { count: internal, average: ratioText(internal, totalNotes) },
                external: { count: external, average: ratioText(external, totalNotes) }
            },
            note_types: noteTypeStats,
            note_type_coverage: coverage,
            periodic_notes: periodicStats,
            folders: { count: folders.size, top_folders: topFolders },
            tags: {
                total: tagUsage.size,
                total_area_notes: areaNotes,
                notes_without_tags: shareOf(areaNotesWithoutTags, areaNotes),
                average_per_note: ratioText(areaTagUsages, areaNotes),
                top_tags: topTags
            },
            mocs: { count: mocs, average_links: ratioText(mocLinks, mocs) },
            people_notes: {
                count: people,
                internal_links: peopleLinks,
                average_links: ratioText(peopleLinks, people)
            },
            ai,
            activity: {
                created_by_month: sortedCounts(createdByMonth),
                created_by_day: sortedCounts(createdByDay),
                age_distribution: ages,
                daily_note_streak: streakOf(dailyNames, now),
                git_commits_by_month: commits.byMonth
            },
            total_tasks: tasks,
            special_files: {
                canvases,
                templates: templateFiles,
                attachments: { public: publicAttachments }
            },
            size: {
                total_bytes: totalBytes,
                md_files_bytes: markdownBytes,
                attachments_bytes: attachmentBytes,
                git_commits: commits.total
            }
        },
        publication: {
            total_published: published.size,
            published_notes_md: publishedNotes,
            public_ratio: {
                public: publishedNotes,
                private: totalNotes - publishedNotes,
                percentage: ratioText(publishedNotes * 100, totalNotes)
            },
            published_words: publishedWords,
            reading_time: readingTime(publishedWords / WORDS_PER_MINUTE),
            books_equivalent: publishedWords / WORDS_PER_BOOK,
            topics,
            published_by_year: Object.fromEntries(publishedByYear),
            published_by_month: sortedCounts(publishedByMonth)
        }
    }
}

/** The current and the longest run of daily notes on following days. */
function streakOf(names: readonly string[], now: Date): { current: number; longest: number } {
    const dates = names
        .map(dailyDate)
        .filter((date): date is Date => date !== undefined)
        .sort((one, two) => one.getTime() - two.getTime())
    let longest = 0
    let run = 0
    for (const [index, date] of dates.entries()) {
        const before = dates[index - 1]
        run = before !== undefined && daysBetween(date, before) === 1 ? run + 1 : 1
        longest = Math.max(longest, run)
    }
    let current = 0
    const last = dates.at(-1)
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    if (last !== undefined && daysBetween(today, last) <= 1) {
        current = 1
        for (let index = dates.length - 1; index > 0; index -= 1) {
            const date = dates[index]
            const before = dates[index - 1]
            if (date === undefined || before === undefined || daysBetween(date, before) !== 1) {
                break
            }
            current += 1
        }
    }
    return { current, longest }
}
