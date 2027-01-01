import {
    readCleanedNote,
    readPrivateProperties,
    readPublishedCanvases,
    readPublishedNotes,
    readStoredCanvas
} from '../src/content-store.ts'
import { readProperties } from '../src/note-properties.ts'
import { languageOfText } from './language.ts'

export type Language = 'en' | 'fr'

/** The JSON of a canvas, as far as the translation reads it. */
export interface CanvasData {
    nodes?: { type?: string; text?: string; label?: string }[]
    edges?: { label?: string }[]
}

/** A published note as the translation reads it: its public text, never the raw file. */
export interface SourceNote {
    readonly id: string
    readonly path: string
    readonly kind: 'note' | 'canvas'
    readonly noteType?: string
    /** What the title of a note of this type starts and ends with: the site reads it, so it stays. */
    readonly prefix?: string
    readonly suffix?: string
    readonly from: Language
    readonly to: Language
    readonly text: string
}

/** An entry of the manifest that can be translated. */
export interface SourceEntry {
    readonly id: string
    readonly path: string
    readonly kind: 'note' | 'canvas'
    readonly noteType?: string
    readonly prefix?: string
    readonly suffix?: string
}

/** Every published note and canvas of the content store that the variable CONTENT_STORE names. */
export async function publishedEntries(): Promise<SourceEntry[]> {
    const [notes, canvases] = await Promise.all([readPublishedNotes(), readPublishedCanvases()])
    return [
        ...notes.map(({ id, vaultPath, noteType }) => ({
            id,
            path: vaultPath,
            kind: 'note' as const,
            ...(noteType === undefined ? {} : { noteType: noteType.name }),
            ...(noteType?.prefix === undefined ? {} : { prefix: noteType.prefix }),
            ...(noteType?.suffix === undefined ? {} : { suffix: noteType.suffix })
        })),
        ...canvases.map(({ id, vaultPath }) => ({
            id,
            path: vaultPath,
            kind: 'canvas' as const
        }))
    ]
}

/** The small words that say the language of a note with no property: a name of four words is not enough. */
const FEWEST_WORDS = 5

/** What a text says without its properties, its code, its comments, its links and its addresses. */
export function proseOf(text: string): string {
    return text
        .replace(/^---\n[\s\S]*?\n---[ \t]*(?:\n|$)/u, '')
        .replace(/^[ \t>]*(`{3,}|~{3,})[\s\S]*?^[ \t>]*\1[ \t]*$/gmu, '')
        .replace(/%%[\s\S]*?%%|<!--[\s\S]*?-->|`[^`\n]*`/gu, '')
        .replace(/!?\[\[[^\]\n]*\]\]/gu, ' ')
        .replace(/\]\([^)\n]*\)|https?:\/\/\S+/gu, ' ')
}

/**
 * The language in which a note is written: its property `language`, else what
 * its text says, else English. About 40 notes are in French with no property.
 */
export function languageOfNote(
    text: string,
    { kind, path, noteType }: Pick<SourceEntry, 'kind' | 'path' | 'noteType'>
): Language {
    if (kind === 'canvas') return languageOfText(cardsOf(text)) ?? 'en'
    const named = readProperties(text)['language']
    if (named === 'fr' || named === 'en') return named
    // The name of a quote is its text. The name of a film says nothing of the note.
    if (noteType?.endsWith('quotes') === true) {
        return languageOfText(`${proseOf(text)} ${path.split('/').at(-1) ?? ''}`) ?? 'en'
    }
    const prose = proseOf(text)
        .replace(/^# .*$/mu, '')
        // The French name of a course or a game in an English note.
        .replace(/"[^"\n]*"|«[^»\n]*»|\[[^\]\n]*(?:\]|$)/gu, ' ')
    return languageOfText(prose, FEWEST_WORDS) ?? 'en'
}

/** The text of the cards of a canvas. */
function cardsOf(text: string): string {
    const canvas = JSON.parse(text) as CanvasData
    return (canvas.nodes ?? []).map((node) => proseOf(node.text ?? '')).join('\n')
}

/** The public text of an entry, with its two languages. */
export async function readSource(
    entry: SourceEntry,
    privateProperties: readonly string[]
): Promise<SourceNote> {
    const text =
        entry.kind === 'canvas'
            ? await readStoredCanvas(entry.path)
            : await readCleanedNote(entry.path, privateProperties)
    const from = languageOfNote(text, entry)
    return { ...entry, text, from, to: from === 'en' ? 'fr' : 'en' }
}

export { readPrivateProperties }
