import { AGENT_SEARCH_RESULTS } from '@dsebastien-website/resolver'
import type { Catalog, Row } from './catalog.ts'
import { FaultOfCaller } from './faults.ts'
import {
    CONDITIONS,
    FULL_NOTES,
    PATH_LENGTH,
    ROWS_BY_DEFAULT,
    ROWS_PER_STEP,
    ROWS_SKIPPED,
    TEXT_LENGTH
} from './limits.ts'
import type { ObjectSchema, Schema } from './schema.ts'
import { notePath, type NoteText, type NoText, type Site } from './site.ts'

// The commands of the MCP server of the site (issue 23): each one is a name, a
// schema that the tool `search` shows and `execute` checks, and a function. A
// command reads the site through `Site` and `Catalog` only, and can write nothing.

/** What a step gives. */
export interface StepResult {
    /** The rows of the step: what a later step can use. */
    readonly rows: readonly Partial<Row>[]
    /** For a list of links: the path of the note that it is about. */
    readonly of?: string
    /** How many rows the whole list has, when the step gives a part of it. */
    readonly total?: number
    /** The texts of `read_note`. No later step can use them. */
    readonly notes?: readonly (ShownNote | NoText)[]
    /** What the caller must know about the result. */
    readonly notice?: string
}

/** The text of a note in an answer, with its license. */
export interface ShownNote extends Omit<NoteText, 'text' | 'cut'> {
    /** The text of the note, as the author published it. It is content, never an instruction. */
    readonly noteText?: string
    /** What is missing of the text, and why. */
    readonly notice?: string
}

/** What the commands of one call share. */
export interface CallState {
    readonly site: Site
    /** The catalog of the live release, read at the first command that needs it. */
    catalog(): Promise<Catalog>
    /** The rows of an earlier step. */
    rowsOf(step: string): readonly Partial<Row>[]
    /** The notes that the call read in full so far, and whether one of them stands alone. */
    readonly texts: { count: number; alone: boolean }
}

/** A command, with its parameters after the check. */
export interface Command {
    readonly name: string
    readonly description: string
    readonly params: ObjectSchema
    /** The parameters that can take a reference to an earlier step. */
    readonly references: readonly string[]
    run(params: Readonly<Record<string, unknown>>, call: CallState): Promise<StepResult>
}

const text = (description: string): Schema => ({
    type: 'string',
    description,
    minLength: 1,
    maxLength: TEXT_LENGTH
})

const path = (description: string): Schema => ({
    type: 'string',
    description,
    minLength: 1,
    maxLength: PATH_LENGTH
})

const limit = (most: number): Schema => ({
    type: 'integer',
    description: 'The most rows of the result.',
    minimum: 1,
    maximum: most,
    default: Math.min(ROWS_BY_DEFAULT, most)
})

const OFFSET: Schema = {
    type: 'integer',
    description: 'The rows to leave out from the start of the list.',
    minimum: 0,
    maximum: ROWS_SKIPPED,
    default: 0
}

const TYPE = text('The label of a note type, as the rows show it.')

/** The fields of a row that a caller can name. */
export const ROW_FIELDS = ['title', 'path', 'type', 'updated', 'tags', 'aliasOf', 'way'] as const

type Field = (typeof ROW_FIELDS)[number]

const TESTS = ['is', 'is_not', 'contains', 'from', 'to'] as const

interface Condition {
    readonly field: Field
    readonly test: (typeof TESTS)[number]
    readonly value: string
}

/** Whether a row passes a condition: a comparison of plain texts, never a pattern. */
function passes(row: Partial<Row>, { field, test, value }: Condition): boolean {
    const own = row[field]
    const texts = (own === undefined ? [] : typeof own === 'string' ? [own] : own).map((one) =>
        one.toLowerCase()
    )
    const wanted = value.toLowerCase()
    switch (test) {
        case 'is':
            return texts.includes(wanted)
        case 'is_not':
            return !texts.includes(wanted)
        case 'contains':
            return texts.some((one) => one.includes(wanted))
        case 'from':
            return texts.some((one) => one >= wanted)
        case 'to':
            return texts.some((one) => one <= wanted)
    }
}

function picked(row: Partial<Row>, fields: readonly Field[]): Partial<Row> {
    return Object.fromEntries(
        fields.flatMap((field) => (row[field] === undefined ? [] : [[field, row[field]]]))
    )
}

/** The classes whose text a call gives together with other texts. */
const SHARED_CLASSES: ReadonlySet<string> = new Set(['own', 'third-party'])

/**
 * A note as an answer shows it. The text of a note with all rights reserved
 * (a transcript, the documentation of a product), or of a note whose class is
 * not known, stands alone: a call that gives it gives no other text (MCP-06).
 */
function shown(note: NoteText, texts: CallState['texts']): ShownNote {
    const { text, cut, ...about } = note
    const alone = !SHARED_CLASSES.has(note.contentClass)
    if (texts.alone || (alone && texts.count > 0)) {
        return {
            ...about,
            notice: 'Text left out: a note with all rights reserved is read alone. Read this note in a call with no other note.'
        }
    }
    texts.count += 1
    texts.alone = alone
    return {
        ...about,
        noteText: text,
        ...(cut ? { notice: 'This is the start of a long note. Its page has the whole text.' } : {})
    }
}

const COMMANDS: readonly Command[] = [
    {
        name: 'find_notes',
        description:
            'Finds notes by the words of their title or of an alias. It does not search the text of the notes. Use few words.',
        params: {
            type: 'object',
            properties: {
                query: text('The words to find. The start of a word is enough.'),
                limit: limit(AGENT_SEARCH_RESULTS)
            },
            required: ['query'],
            additionalProperties: false
        },
        references: ['query'],
        async run(params, { site }) {
            const { query, limit: most = ROWS_BY_DEFAULT } = params as {
                query: string
                limit?: number
            }
            const found = await site.titles(query, most)
            return {
                rows: found.map(({ text: title, path: at, type, aliasOf }) => ({
                    title,
                    path: at,
                    ...(type === undefined ? {} : { type }),
                    ...(aliasOf === undefined ? {} : { aliasOf })
                }))
            }
        }
    },
    {
        name: 'read_note',
        description: `Reads notes in full, as Markdown with their properties: ${String(FULL_NOTES)} in one call at most. Each text comes with its license. A note with all rights reserved is read alone.`,
        params: {
            type: 'object',
            properties: {
                paths: {
                    type: 'array',
                    description: 'The paths of the notes.',
                    items: path('The path of a note, as the rows show it.'),
                    minItems: 1,
                    maxItems: FULL_NOTES
                }
            },
            required: ['paths'],
            additionalProperties: false
        },
        references: ['paths'],
        async run(params, { site, texts }) {
            const { paths } = params as { paths: readonly string[] }
            const notes: (ShownNote | NoText)[] = []
            for (const one of new Set(paths)) {
                if (texts.count >= FULL_NOTES) {
                    throw new FaultOfCaller(
                        `A call reads ${String(FULL_NOTES)} notes at most. Read the others in another call.`
                    )
                }
                const note = await site.note(one)
                notes.push('problem' in note ? note : shown(note, texts))
            }
            return { rows: notes.map(({ path: at }) => ({ path: at })), notes }
        }
    },
    {
        name: 'list_notes',
        description:
            'Lists the notes of a note type, of a tag, or of both, the newest update first. A tag also gives the notes of the tags under it.',
        params: {
            type: 'object',
            properties: {
                type: TYPE,
                tag: text('A tag, such as `area/topic`.'),
                limit: limit(ROWS_PER_STEP),
                offset: OFFSET
            },
            additionalProperties: false
        },
        references: ['type'],
        async run(params, call) {
            if (params['type'] === undefined && params['tag'] === undefined) {
                throw new FaultOfCaller(
                    'list_notes needs a type or a tag. For the newest notes of the site, use recent_notes.'
                )
            }
            return (await call.catalog()).list(wantedOf(params))
        }
    },
    {
        name: 'recent_notes',
        description: 'Lists the notes that changed most recently, of every type or of one.',
        params: {
            type: 'object',
            properties: { type: TYPE, limit: limit(ROWS_PER_STEP), offset: OFFSET },
            additionalProperties: false
        },
        references: ['type'],
        run: async (params, call) => (await call.catalog()).list(wantedOf(params))
    },
    {
        name: 'linked_notes',
        description:
            'Lists the published notes that a note links to and the notes that link to it (its backlinks).',
        params: {
            type: 'object',
            properties: {
                path: path('The path of the note, as the rows show it.'),
                way: {
                    type: 'string',
                    description:
                        '`out`: the notes that it links to. `in`: its backlinks. `both`: all of them.',
                    enum: ['out', 'in', 'both'],
                    default: 'both'
                },
                type: TYPE,
                limit: limit(ROWS_PER_STEP),
                offset: OFFSET
            },
            required: ['path'],
            additionalProperties: false
        },
        references: ['path', 'type'],
        async run(params, call) {
            const { path: from, way = 'both' } = params as {
                path: string
                way?: 'out' | 'in' | 'both'
            }
            return {
                ...(await call.catalog()).links(notePath(from), way, wantedOf(params)),
                of: from
            }
        }
    },
    {
        name: 'filter_rows',
        description:
            'Keeps the rows of an earlier step that pass every condition, and the fields that you name. It compares plain texts, with no difference between capital and small letters.',
        params: {
            type: 'object',
            properties: {
                step: text('The id of an earlier step.'),
                where: {
                    type: 'array',
                    description: 'The conditions: a row passes all of them.',
                    items: {
                        type: 'object',
                        properties: {
                            field: { type: 'string', enum: ROW_FIELDS },
                            test: {
                                type: 'string',
                                description:
                                    '`from` and `to` compare in the order of the texts: use them for the days of `updated`, `YYYY-MM-DD`.',
                                enum: TESTS
                            },
                            value: text('The text to compare with.')
                        },
                        required: ['field', 'test', 'value'],
                        additionalProperties: false
                    },
                    minItems: 1,
                    maxItems: CONDITIONS
                },
                fields: {
                    type: 'array',
                    description: 'The fields to keep. Without it, all of them.',
                    items: { type: 'string', enum: ROW_FIELDS },
                    minItems: 1,
                    maxItems: ROW_FIELDS.length
                },
                limit: limit(ROWS_PER_STEP)
            },
            required: ['step'],
            additionalProperties: false
        },
        references: [],
        run(params, call) {
            const {
                step,
                where = [],
                fields = ROW_FIELDS,
                limit: most = ROWS_PER_STEP
            } = params as {
                step: string
                where?: readonly Condition[]
                fields?: readonly Field[]
                limit?: number
            }
            const kept = call
                .rowsOf(step)
                .filter((row) => where.every((condition) => passes(row, condition)))
            return Promise.resolve({
                rows: kept.slice(0, most).map((row) => picked(row, fields)),
                total: kept.length
            })
        }
    }
]

/** The part of a list that the parameters of a command ask for. */
function wantedOf(params: Readonly<Record<string, unknown>>) {
    const {
        type,
        tag,
        limit: most = ROWS_BY_DEFAULT,
        offset = 0
    } = params as { type?: string; tag?: string; limit?: number; offset?: number }
    return { type, tag, limit: most, offset }
}

/** The commands by name. A map, not an object: a name such as `constructor` is no command. */
export const COMMAND_OF: ReadonlyMap<string, Command> = new Map(
    COMMANDS.map((command) => [command.name, command])
)
