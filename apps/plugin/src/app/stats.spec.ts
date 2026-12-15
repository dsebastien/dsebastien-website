import { describe, expect, test } from 'bun:test'
import type { ManifestEntry } from '../publishing/manifest.ts'
import { statsText, vaultStatsFrom } from './stats-schema.ts'
import {
    JOB_ROLE_TAGS,
    PRIVATE_TYPE_TAGS,
    publishedPaths,
    StatsStopped,
    TYPE_TAGS,
    vaultStats
} from './stats.ts'
import type { StatsSite, StatsSource } from './stats.ts'

// The vault statistics (issue 58, slice A): the plugin computes `stats.json`
// as the vault template did, through a source that Obsidian gives. Every note,
// folder, tag and type here is invented. The dates are local, as in the
// template: the expected values do not depend on the time zone.

/** A note of the invented vault. */
interface FakeNote {
    readonly path: string
    readonly text: string
    readonly type?: string
    readonly created?: unknown
    readonly tags?: unknown
    readonly stage?: string
    readonly links?: readonly string[]
    readonly embeds?: number
    readonly tasks?: number
    readonly ctime?: Date
    readonly mtime?: Date
}

interface FakeVault {
    readonly notes: readonly FakeNote[]
    readonly files?: readonly { readonly path: string; readonly size: number }[]
    readonly folders?: readonly string[]
    readonly types?: unknown
    readonly statuses?: Readonly<Record<string, unknown>>
    readonly git?: (args: readonly string[], signal?: AbortSignal) => Promise<string>
    readonly hidden?: Readonly<Record<string, readonly string[]>>
    readonly hiddenFiles?: readonly string[]
    readonly templates?: string
    readonly recognize?: (path: string) => unknown
    readonly noteTypes?: () => Promise<unknown>
    readonly read?: (path: string) => void
}

/** The moment of the run: 1 April 2031, noon, local time. */
const NOW = new Date(2031, 3, 1, 12, 0, 0)

function day(text: string): Date {
    const [year, month, date] = text.split('-').map(Number)
    return new Date(year ?? 0, (month ?? 1) - 1, date ?? 1)
}

const SEEDS = {
    id: 'seeds',
    name: 'Seed Packets',
    description: 'Packets of seeds',
    tags: ['type/seed_packet'],
    associatedFolder: 'Beds/Seeds',
    status: true
}
const IDEAS = {
    id: 'ideas',
    name: 'Ideas',
    tags: [TYPE_TAGS.permanentNote],
    associatedFolder: 'Beds/Ideas'
}
const DAYS = {
    id: 'days',
    name: 'Days',
    tags: [`${TYPE_TAGS.periodicNote}/daily`],
    associatedFolder: 'Days/{{date:YYYY}}'
}
const SECRET = {
    id: 'secret',
    name: 'Secret Things',
    tags: [`${PRIVATE_TYPE_TAGS[0] ?? ''}/garden`],
    associatedFolder: 'Shed'
}
const GADGETS = {
    id: 'gadgets',
    name: 'Gadgets',
    description: 'The gadgets of Knowii',
    tags: ['type/gadget'],
    associatedFolder: 'Biz'
}

const STAGES = {
    success: true,
    data: {
        property: 'stage',
        values: [
            { value: 'sown', done: true, outcome: 'success' },
            { value: 'lost', done: true, outcome: 'failure' },
            { value: 'queued', done: false, role: 'backlog' }
        ]
    }
}

const PUBLISHED = new Set([
    'Beds/Seeds/Carrots.md',
    'Beds/Ideas/Mulch.md',
    'Loose note.md',
    'Files/photo.png'
])

/** The content store of a test: these published paths, and a deny list. */
function site(published: ReadonlySet<string>, denyList: readonly string[] = []): StatsSite {
    return { published, denyList }
}

/** The invented vault of most tests. */
const GARDEN: FakeVault = {
    notes: [
        {
            path: 'Beds/Seeds/Carrots.md',
            text: 'Carrots like loose soil. https://example.org/raw',
            type: 'seeds',
            stage: 'sown',
            created: '2031-03-30',
            tags: ['compost', 'veg/roots'],
            links: ['Beds/Ideas/Mulch', 'https://example.org/a'],
            embeds: 1,
            tasks: 2,
            mtime: new Date(2031, 2, 31, 10)
        },
        {
            path: 'Beds/Seeds/Beans.md',
            text: 'Beans failed.',
            type: 'seeds',
            stage: 'lost',
            created: '2030-01-10',
            tags: ['compost'],
            mtime: day('2030-06-01')
        },
        {
            path: 'Beds/Ideas/Mulch.md',
            text: 'Mulch keeps water in the soil.',
            type: 'ideas',
            created: '2031-04-01',
            tags: [],
            mtime: new Date(2031, 3, 1, 8)
        },
        {
            path: 'Days/2031/2031-03-31.md',
            text: 'Rain all day.',
            type: 'days',
            created: '2031-03-31',
            tags: ['weather'],
            mtime: day('2031-03-31')
        },
        {
            path: 'Days/2031/2031-04-01.md',
            text: 'Sun.',
            type: 'days',
            created: '2031-04-01',
            mtime: day('2031-04-01')
        },
        {
            path: 'Shed/Key code.md',
            text: 'Hidden.',
            type: 'secret',
            created: '2029-01-01',
            tags: ['compost'],
            mtime: day('2029-02-01')
        },
        {
            path: 'Biz/Gadget one.md',
            text: 'Gadget.',
            type: 'gadgets',
            created: 'someday',
            ctime: day('2031-02-01'),
            mtime: day('2031-02-01')
        },
        {
            path: 'Loose note.md',
            text: 'Loose.',
            tags: [JOB_ROLE_TAGS[0]],
            ctime: day('2031-03-15'),
            mtime: day('2031-03-15')
        }
    ],
    files: [
        { path: 'Files/photo.png', size: 100 },
        { path: 'Files/plan.pdf', size: 50 },
        { path: 'Beds/Garden.canvas', size: 30 }
    ],
    types: { success: true, data: [SEEDS, IDEAS, DAYS, SECRET, GADGETS] },
    statuses: { seeds: STAGES },
    templates: 'Kit/Templates'
}

/** Every folder above a path, as Obsidian lists them. */
function foldersAbove(path: string): string[] {
    const parts = path.split('/').slice(0, -1)
    return parts.map((_, index) => parts.slice(0, index + 1).join('/'))
}

/** The source of an invented vault, as the plugin gives it from Obsidian. */
function sourceOf(vault: FakeVault): StatsSource {
    const notes = new Map(vault.notes.map((note) => [note.path, note]))
    const files = vault.files ?? []
    const folders = new Set([
        ...(vault.folders ?? []),
        ...[...notes.keys(), ...files.map((file) => file.path)].flatMap(foldersAbove)
    ])
    return {
        now: () => NOW,
        entries: () => [
            ...[...folders].map((path) => ({ path, folder: true, size: 0, ctime: 0, mtime: 0 })),
            ...vault.notes.map((note) => {
                const created = note.ctime ?? note.mtime ?? NOW
                return {
                    path: note.path,
                    folder: false,
                    size: 10,
                    ctime: created.getTime(),
                    mtime: (note.mtime ?? created).getTime()
                }
            }),
            ...files.map((file) => ({
                path: file.path,
                folder: false,
                size: file.size,
                ctime: NOW.getTime(),
                mtime: NOW.getTime()
            }))
        ],
        read: (path) => {
            vault.read?.(path)
            const note = notes.get(path)
            return note === undefined
                ? Promise.reject(new Error(`no note ${path}`))
                : Promise.resolve(note.text)
        },
        metadata: (path) => {
            const note = notes.get(path)
            if (note === undefined) {
                return undefined
            }
            const frontmatter: Record<string, unknown> = {}
            if (note.created !== undefined) {
                frontmatter['created'] = note.created
            }
            if (note.tags !== undefined) {
                frontmatter['tags'] = note.tags
            }
            if (note.stage !== undefined) {
                frontmatter['stage'] = note.stage
            }
            return {
                frontmatter,
                links: note.links ?? [],
                embeds: note.embeds ?? 0,
                tasks: note.tasks ?? 0
            }
        },
        noteTypes: vault.noteTypes ?? (() => Promise.resolve(vault.types)),
        noteTypeStatus: (id) => Promise.resolve(vault.statuses?.[id] ?? { success: false }),
        recognize: (path) =>
            Promise.resolve(
                vault.recognize?.(path) ?? {
                    success: true,
                    data: notes.get(path)?.type === undefined ? null : { id: notes.get(path)?.type }
                }
            ),
        git:
            vault.git ??
            ((args) =>
                Promise.resolve(
                    args[0] === 'rev-list' ? '7\n' : '2031-04\n2031-04\n2031-03\n2030-12\n'
                )),
        hiddenFolders: (folder) => Promise.resolve(vault.hidden?.[folder] ?? []),
        hiddenExists: (path) => Promise.resolve(vault.hiddenFiles?.includes(path) ?? false),
        templatesFolder: () => vault.templates
    }
}

describe('the vault statistics (issue 58, slice A)', () => {
    test('the counts, the words and the published notes of the manifest', async () => {
        const stats = await vaultStats(sourceOf(GARDEN), site(PUBLISHED))

        expect(stats.generated_at).toBe('2031-04-01 12:00:00')
        expect(stats.overall.total_notes).toBe(8)
        expect(stats.overall.total_words).toBe(23)
        expect(stats.overall.reading_time).toEqual({ minutes: 0.092, formatted: '0 minutes' })
        expect(stats.overall.books_equivalent).toBeCloseTo(23 / 90000, 12)
        expect(stats.publication).toMatchObject({
            total_published: 4,
            published_notes_md: 3,
            public_ratio: { public: 3, private: 5, percentage: '37.5' },
            published_words: 15,
            reading_time: { minutes: 0.06, formatted: '0 minutes' }
        })
        expect(stats.overall.special_files).toEqual({
            canvases: 1,
            templates: 0,
            attachments: { public: 1 }
        })
        expect(stats.overall.size).toEqual({
            total_bytes: 260,
            md_files_bytes: 80,
            attachments_bytes: 150,
            git_commits: 7
        })
    })

    test('the note types: the private ones stay out, an excluded type counts apart, a status is bucketed', async () => {
        const stats = await vaultStats(sourceOf(GARDEN), site(PUBLISHED))

        expect(stats.overall.note_type_coverage).toEqual({ typed: 6, untyped: 1, excluded: 1 })
        expect(Object.keys(stats.overall.note_types)).toEqual(['seed_packets', 'days', 'ideas'])
        expect(stats.overall.note_types).toEqual({
            seed_packets: {
                count: 2,
                formatted_name: 'Seed Packets',
                words: 10,
                average_words: 5,
                average_internal_links: '1.0',
                created_by_year: { '2030': 1, '2031': 1 },
                status: { done: 1, abandoned: 1 }
            },
            days: {
                count: 2,
                formatted_name: 'Days',
                words: 4,
                average_words: 2,
                average_internal_links: '0.0',
                created_by_year: { '2031': 2 }
            },
            ideas: {
                count: 1,
                formatted_name: 'Ideas',
                words: 6,
                average_words: 6,
                average_internal_links: '0.0',
                created_by_year: { '2031': 1 }
            }
        })
        expect(JSON.stringify(stats)).not.toContain('Secret')
    })

    test('the periodic notes and the streak of the daily notes', async () => {
        const stats = await vaultStats(sourceOf(GARDEN), site(PUBLISHED))

        expect(stats.overall.periodic_notes).toEqual({
            daily: {
                count: 2,
                words: 4,
                average_words: 2,
                internal_links: 0,
                average_internal_links: 0,
                books: 4 / 90000,
                reading_minutes: 0.016,
                reading_hours: 0.016 / 60,
                reading_time: { minutes: 0.016, formatted: '0 minutes' },
                books_equivalent: '0.00'
            }
        })
        expect(stats.overall.activity.daily_note_streak).toEqual({ current: 2, longest: 2 })
    })

    test('a streak that ended, with a day that is not a date', async () => {
        const daily = (name: string): FakeNote => ({
            path: `Days/2031/${name}.md`,
            text: 'A day.',
            type: 'days',
            created: '2031-03-01'
        })
        const vault: FakeVault = {
            ...GARDEN,
            notes: ['2031-03-20', '2031-03-21', '2031-03-22', '2031-03-29', 'Notes'].map(daily)
        }

        const stats = await vaultStats(sourceOf(vault), site(new Set()))

        expect(stats.overall.activity.daily_note_streak).toEqual({ current: 0, longest: 3 })
    })

    test('the folders: the system, private, periodic, excluded and template folders stay out; the top folders are under the areas', async () => {
        const vault: FakeVault = { ...GARDEN, folders: ['Kit/Templates', '.trash'] }

        const stats = await vaultStats(sourceOf(vault), site(PUBLISHED))

        // The root, Beds, Beds/Seeds, Beds/Ideas and Files.
        expect(stats.overall.folders.count).toBe(5)
        expect(Object.keys(stats.overall.folders.top_folders)).toEqual(['Beds/Seeds', 'Beds/Ideas'])
        expect(stats.overall.folders.top_folders).toEqual({
            'Beds/Seeds': {
                words: 10,
                internal_links: 2,
                note_count: 2,
                reading_time: { minutes: 0, formatted: '0 minutes' },
                books_equivalent: '0.00',
                growth_rate: '0.1'
            },
            'Beds/Ideas': {
                words: 6,
                internal_links: 0,
                note_count: 1,
                reading_time: { minutes: 0, formatted: '0 minutes' },
                books_equivalent: '0.00',
                growth_rate: '30.0'
            }
        })
    })

    test('a top folder has a published note and is not under the deny list, even when another folder is larger (decision of the author of 2026-12-15)', async () => {
        const unpublished = ['One', 'Two', 'Three'].map((name) => ({
            path: `Beds/Sheds/${name}.md`,
            text: `${name} shed.`,
            created: '2031-03-01'
        }))
        const denied = ['One', 'Two', 'Three'].map((name) => ({
            path: `Beds/Locked/${name}.md`,
            text: `${name} lock.`,
            created: '2031-03-01'
        }))
        const deep = ['One', 'Two', 'Three'].map((name) => ({
            path: `Beds/Locked/Deep/${name}.md`,
            text: `${name} deep.`,
            created: '2031-03-01'
        }))
        const vault: FakeVault = {
            ...GARDEN,
            notes: [...GARDEN.notes, ...unpublished, ...denied, ...deep]
        }
        const published = new Set([...PUBLISHED, 'Beds/Locked/One.md', 'Beds/Locked/Deep/One.md'])

        const stats = await vaultStats(sourceOf(vault), site(published, ['Beds/Locked']))

        expect(Object.keys(stats.overall.folders.top_folders)).toEqual(['Beds/Seeds', 'Beds/Ideas'])
        // The count of a top folder stays the count of all its notes, published or not.
        expect(stats.overall.folders.top_folders['Beds/Seeds']?.note_count).toBe(2)
    })

    test('the tags and the topics of the published notes', async () => {
        const stats = await vaultStats(sourceOf(GARDEN), site(PUBLISHED))

        expect(stats.overall.tags).toEqual({
            total: 4,
            total_area_notes: 3,
            notes_without_tags: { count: 1, percentage: '33.3' },
            average_per_note: '1.0',
            top_tags: {
                'compost': { count: 3, formatted_name: 'Compost' },
                'veg/roots': { count: 1, formatted_name: 'Roots Veg' }
            }
        })
        expect(stats.publication.topics).toEqual({
            compost: { count: 1, formatted_name: 'Compost', growth_rate: '0.1' }
        })
    })

    test('the age of the content, its updates and the activity', async () => {
        const stats = await vaultStats(sourceOf(GARDEN), site(PUBLISHED))

        expect(stats.overall.content_age).toEqual({
            average_days: { days: 168, formatted: '5 months, 18 days' },
            oldest_note: {
                days: 820,
                formatted: '2 years, 3 months, 10 days',
                date: '2029-01-01'
            },
            newest_note: { days: 0, formatted: '0 days', date: '2031-04-01' },
            updates: {
                last_week: { count: 4, percentage: '50.0' },
                last_month: { count: 5, percentage: '62.5' },
                last_quarter: { count: 6, percentage: '75.0' },
                last_year: { count: 7, percentage: '87.5' },
                this_year: { count: 6, percentage: '75.0' }
            }
        })
        expect(stats.overall.activity).toMatchObject({
            created_by_month: {
                '2029-01': 1,
                '2030-01': 1,
                '2031-02': 1,
                '2031-03': 3,
                '2031-04': 2
            },
            created_by_day: {
                '2031-02-01': 1,
                '2031-03-15': 1,
                '2031-03-30': 1,
                '2031-03-31': 1,
                '2031-04-01': 2
            },
            age_distribution: { '0-1m': 5, '1-6m': 1, '6-12m': 0, '1-2y': 1, '2y+': 1 },
            git_commits_by_month: { '2030-12': 1, '2031-03': 1, '2031-04': 2 }
        })
        expect(Object.keys(stats.overall.activity.created_by_month)).toEqual([
            '2029-01',
            '2030-01',
            '2031-02',
            '2031-03',
            '2031-04'
        ])
        expect(stats.publication.published_by_year).toEqual({ '2031': 3 })
        expect(stats.publication.published_by_month).toEqual({ '2031-03': 2, '2031-04': 1 })
    })

    test('the links, the tasks, the maps of content and the people notes', async () => {
        const maps = {
            id: 'maps',
            name: 'Maps',
            tags: [TYPE_TAGS.mapOfContent],
            associatedFolder: 'Beds/Maps'
        }
        const people = {
            id: 'people',
            name: 'Gardeners',
            tags: [TYPE_TAGS.person],
            associatedFolder: 'Beds/People'
        }
        const vault: FakeVault = {
            ...GARDEN,
            types: { success: true, data: [IDEAS, maps, people] },
            notes: [
                {
                    path: 'Beds/Maps/Soil map.md',
                    text: 'See [x](https://example.org/b) and https://example.org/c.',
                    type: 'maps',
                    links: ['Beds/Ideas/Mulch', 'https://example.org/b'],
                    embeds: 1,
                    tasks: 1
                },
                {
                    path: 'Beds/People/Ann.md',
                    text: 'Ann.',
                    type: 'people',
                    links: ['Beds/Maps/Soil map', 'https://example.org/d'],
                    tasks: 2
                },
                { path: 'Beds/Ideas/Mulch.md', text: 'Mulch.', type: 'ideas' }
            ]
        }

        const stats = await vaultStats(
            sourceOf(vault),
            site(new Set(['Beds/Ideas/Mulch.md', 'Beds/Maps/Soil map.md']))
        )

        // Internal: 1 + 1 of the map, 1 of the person. External: 1 link and 1 raw address, 1 link.
        expect(stats.overall.links).toEqual({
            internal: { count: 3, average: '1.0' },
            external: { count: 3, average: '1.0' }
        })
        expect(stats.overall.total_tasks).toBe(3)
        expect(stats.overall.mocs).toEqual({ count: 1, average_links: '3.0' })
        expect(stats.overall.people_notes).toEqual({
            count: 1,
            internal_links: 1,
            average_links: '1.0'
        })
        // The folder of the people notes is never a top folder.
        expect(Object.keys(stats.overall.folders.top_folders)).toEqual(['Beds/Ideas', 'Beds/Maps'])
    })

    test('the commits of the vault and its AI assets', async () => {
        const asked: string[][] = []
        const signals: (AbortSignal | undefined)[] = []
        const stop = new AbortController()
        const vault: FakeVault = {
            ...GARDEN,
            notes: [
                ...GARDEN.notes,
                { path: 'Helpers/Agents/Gardener/SOUL.md', text: 'I garden.' },
                { path: 'Helpers/Agents/Draft/Notes.md', text: 'Draft.' }
            ],
            folders: ['Helpers/Wikis/Soil', 'Helpers/Wikis/Rain', 'Other/Wikis/Lost'],
            hidden: {
                '.claude/skills': [
                    '.claude/skills/water',
                    '.claude/skills/prune',
                    '.claude/skills/empty'
                ]
            },
            hiddenFiles: ['.claude/skills/water/SKILL.md', '.claude/skills/prune/SKILL.md'],
            git: (args, signal) => {
                asked.push([...args])
                signals.push(signal)
                return Promise.resolve(args[0] === 'rev-list' ? '42\n' : '2031-04\n')
            }
        }

        const stats = await vaultStats(sourceOf(vault), site(PUBLISHED), stop.signal)

        expect(stats.overall.ai).toEqual({ skills: 2, agents: 1, wikis: 2 })
        // A stop stops git too.
        expect(signals).toEqual([stop.signal, stop.signal])
        expect(stats.overall.size.git_commits).toBe(42)
        expect(stats.overall.activity.git_commits_by_month).toEqual({ '2031-04': 1 })
        expect(asked).toEqual(
            expect.arrayContaining([
                ['rev-list', '--count', 'HEAD'],
                ['log', '--date=format:%Y-%m', '--format=%ad']
            ]) as string[][]
        )
    })

    test('a template counts as a template, and its bytes are not the bytes of the notes', async () => {
        const vault: FakeVault = {
            ...GARDEN,
            notes: [...GARDEN.notes, { path: 'Kit/Templates/TPL Seed.md', text: 'Template.' }]
        }

        const stats = await vaultStats(sourceOf(vault), site(PUBLISHED))

        expect(stats.overall.special_files.templates).toBe(1)
        expect(stats.overall.size).toMatchObject({ total_bytes: 270, md_files_bytes: 80 })
        expect(stats.overall.total_notes).toBe(9)
    })

    test('the stats pass their schema', async () => {
        const stats = await vaultStats(sourceOf(GARDEN), site(PUBLISHED))

        expect(vaultStatsFrom(JSON.parse(statsText(stats)) as unknown)).toEqual(stats)
    })
})

/** The error of a computation that must fail. */
async function failureOf(computation: Promise<unknown>): Promise<() => never> {
    try {
        await computation
    } catch (error) {
        return () => {
            throw error
        }
    }
    return () => {
        throw new Error('the computation did not fail')
    }
}

describe('the vault statistics are all or nothing (rule 23)', () => {
    // The answer of the Starter Kit for a note type with a status but no
    // status definition, as a real vault gives it: the template read it as no
    // status.
    test('a status answer with no data is no status of the type', async () => {
        const answer = JSON.parse('{"success":true,"data":null}') as unknown
        const vault: FakeVault = { ...GARDEN, statuses: { seeds: answer } }

        const stats = await vaultStats(sourceOf(vault), site(PUBLISHED))

        expect(stats.overall.note_types['seed_packets']).toEqual({
            count: 2,
            formatted_name: 'Seed Packets',
            words: 10,
            average_words: 5,
            average_internal_links: '1.0',
            created_by_year: { '2030': 1, '2031': 1 }
        })
    })

    test('a status whose data has another shape gives no stats', async () => {
        const answer = { success: true, data: { property: 7, values: [] } }
        const vault: FakeVault = { ...GARDEN, statuses: { seeds: answer } }

        expect(await failureOf(vaultStats(sourceOf(vault), site(PUBLISHED)))).toThrow(
            /gave a status that the stats cannot read/u
        )
    })

    test('without the note types of the Starter Kit, there are no stats', async () => {
        const vault: FakeVault = { ...GARDEN, types: { success: false, error: 'not ready' } }

        expect(await failureOf(vaultStats(sourceOf(vault), site(PUBLISHED)))).toThrow(
            /the Obsidian Starter Kit plugin gave no note types/u
        )
    })

    test('without git, there are no stats', async () => {
        const vault: FakeVault = {
            ...GARDEN,
            git: () => Promise.reject(new Error('spawn git ENOENT'))
        }

        expect(await failureOf(vaultStats(sourceOf(vault), site(PUBLISHED)))).toThrow(
            /spawn git ENOENT/u
        )
    })

    test('a vault with no note gives no stats', async () => {
        const vault: FakeVault = { ...GARDEN, notes: [] }

        expect(await failureOf(vaultStats(sourceOf(vault), site(PUBLISHED)))).toThrow(/no note/u)
    })

    test('a stop while the Starter Kit answers ends the computation there: git never runs', async () => {
        const stop = new AbortController()
        const asked: string[][] = []
        const vault: FakeVault = {
            ...GARDEN,
            noteTypes: () => {
                stop.abort()
                return Promise.resolve(GARDEN.types)
            },
            git: (args) => {
                asked.push([...args])
                return Promise.resolve('1\n')
            }
        }

        expect(await failureOf(vaultStats(sourceOf(vault), site(PUBLISHED), stop.signal))).toThrow(
            StatsStopped
        )
        expect(asked).toEqual([])
    })

    test('a stop in the loop of the notes ends it at the note that it reads', async () => {
        const stop = new AbortController()
        const reads: string[] = []
        const vault: FakeVault = {
            ...GARDEN,
            read: (path) => {
                reads.push(path)
                if (reads.length === 2) {
                    stop.abort()
                }
            }
        }

        expect(await failureOf(vaultStats(sourceOf(vault), site(PUBLISHED), stop.signal))).toThrow(
            StatsStopped
        )
        expect(reads).toHaveLength(2)
    })

    test('a stop before the start ends the computation with no stats', async () => {
        const stop = new AbortController()
        stop.abort()

        expect(await failureOf(vaultStats(sourceOf(GARDEN), site(PUBLISHED), stop.signal))).toThrow(
            StatsStopped
        )
    })
})

describe('the published paths of the manifest', () => {
    function entry(path: string, state: ManifestEntry['state'], attachments: string[]) {
        return {
            path,
            state,
            attachments: attachments.map((file) => ({
                hash: 'sha256:00',
                link: file,
                path: file,
                size: 1
            }))
        } as unknown as ManifestEntry
    }

    test('the published notes and canvases and the files that they use, not the unpublished notes', () => {
        const manifest = new Map([
            ['Beds/A.md', entry('Beds/A.md', 'published', ['Files/a.png', 'Files/b.png'])],
            ['Beds/Map.canvas', entry('Beds/Map.canvas', 'published', ['Files/a.png'])],
            ['Beds/Gone.md', entry('Beds/Gone.md', 'unpublished', ['Files/c.png'])]
        ])

        expect([...publishedPaths(manifest)].sort()).toEqual([
            'Beds/A.md',
            'Beds/Map.canvas',
            'Files/a.png',
            'Files/b.png'
        ])
    })
})
