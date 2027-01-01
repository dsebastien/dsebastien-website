import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { textOfKey, type CutNote, type Part } from './parts.ts'
import type { Example } from './request.ts'
import type { Language, SourceNote } from './source.ts'

// The stored translations. They are the cache: a text that has a translation
// is never sent again. A translation is found by the text of its part, so a
// change of one paragraph leaves all the others as they are, also when the
// note moved or its paragraphs changed their order.

/** What makes a translation: the model, how hard it thinks, and the instructions with the word list in them. */
export interface Recipe {
    readonly model: string
    readonly effort: 'low' | 'medium' | 'high'
    readonly instructions: Readonly<Record<Language, string>>
}

export function hashOf(...texts: readonly string[]): string {
    const hash = createHash('sha256')
    for (const text of texts) hash.update(`${String(Buffer.byteLength(text))}:${text}`)
    return hash.digest('hex')
}

/** The key of a recipe for one direction. Another model, instruction or word gives another key. */
export function recipeKey(recipe: Recipe, from: Language): string {
    return hashOf(recipe.model, recipe.effort, recipe.instructions[from]).slice(0, 16)
}

/** The key of the translation of a note: source text + model + instructions + word list. */
export function translationKey(note: SourceNote, recipe: Recipe): string {
    return hashOf(note.text, recipeKey(recipe, note.from))
}

export interface PartTranslation {
    /** The key of the part: the text of the source with its marks, and for a repeat the heading above it. */
    readonly source: string
    /** The translation with its marks. */
    readonly text: string
    /** The recipe that made it. */
    readonly recipe: string
    /** A correction by hand wins over the machine as long as its source is the same. */
    readonly by: 'model' | 'hand'
}

export interface TranslationRecord {
    readonly version: 1
    readonly noteId: string
    readonly from: Language
    readonly to: Language
    /** The key of the last complete translation, or an empty text before the first one. */
    readonly key: string
    /** `shown`: complete and accepted. `refused`: the check said no. `open`: parts are missing. */
    readonly state: 'shown' | 'refused' | 'open'
    readonly findings: readonly string[]
    /** The parts in the order of the note, and the parts that left it with the last change. */
    readonly parts: readonly PartTranslation[]
}

/** The record that holds the texts that many notes share: `My Review`, `Key Points`. */
export const SHARED_ID = 'shared'

/** Writes a file so that a stop halfway leaves the old one. */
export function writeWhole(file: string, text: string): void {
    mkdirSync(dirname(file), { recursive: true })
    const temporary = `${file}.${String(process.pid)}.tmp`
    writeFileSync(temporary, text)
    renameSync(temporary, file)
}

/** A JSON file, or `undefined` when there is none. */
export function readJson(file: string): unknown {
    try {
        return JSON.parse(readFileSync(file, 'utf8')) as unknown
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw error
    }
}

/** The folder of the translations: one record and one text per note and language. */
export class TranslationStore {
    readonly folder: string

    constructor(folder: string) {
        this.folder = folder
    }

    record(noteId: string, from: Language, to: Language): TranslationRecord {
        const file = join(this.folder, 'records', to, `${noteId}.json`)
        // The prototype wrote the file itself: no check of its shape.
        const record = readJson(file) as TranslationRecord | undefined
        return (
            record ?? {
                version: 1,
                noteId,
                from,
                to,
                key: '',
                state: 'open',
                findings: [],
                parts: []
            }
        )
    }

    write(record: TranslationRecord): void {
        const file = join(this.folder, 'records', record.to, `${record.noteId}.json`)
        writeWhole(file, `${JSON.stringify(record, null, 1)}\n`)
    }

    /** The translated note, as the site would read it. */
    writeText(note: SourceNote, text: string): string {
        const end = note.kind === 'canvas' ? 'canvas' : 'md'
        const file = join(this.folder, 'texts', note.to, `${note.id}.${end}`)
        writeWhole(file, text)
        return file
    }
}

/** What a note needs now. */
export interface Work {
    /**
     * `fresh`: nothing to do. `older`: complete, made by an older recipe: it
     * stays until the author asks for everything again. `send`: parts are
     * missing.
     */
    readonly kind: 'fresh' | 'older' | 'send'
    /** The translation of each part that has one. */
    readonly texts: ReadonlyMap<number, string>
    readonly missing: readonly Part[]
}

/**
 * What a note needs: the parts of its present text that have no translation.
 *
 * @param all true for "translate everything again": a part of an older recipe is missing then
 */
export function workFor(
    note: SourceNote,
    cut: CutNote,
    record: TranslationRecord,
    shared: TranslationRecord,
    recipe: Recipe,
    all = false
): Work {
    const present = recipeKey(recipe, note.from)
    const known = new Map<string, PartTranslation>()
    for (const part of [...shared.parts, ...record.parts]) {
        if (!all || part.by === 'hand' || part.recipe === present) known.set(part.source, part)
    }
    const texts = new Map<number, string>()
    const missing: Part[] = []
    let isOlder = false
    for (const part of cut.parts) {
        const translation = known.get(part.key)
        if (translation === undefined) missing.push(part)
        else {
            texts.set(part.index, translation.text)
            isOlder ||= translation.by === 'model' && translation.recipe !== present
        }
    }
    const kind = missing.length > 0 ? 'send' : isOlder ? 'older' : 'fresh'
    return { kind, texts, missing }
}

/** The most texts around a changed part that go with it. */
const MOST_EXAMPLES = 8

/**
 * The present translation around the missing parts: the part before and after
 * each, and the old text that stood in its place. The model keeps its words.
 */
export function examplesFor(cut: CutNote, record: TranslationRecord, work: Work): Example[] {
    if (record.parts.length === 0) return []
    const present = new Set(cut.parts.map((part) => part.key))
    const places = new Map(record.parts.map((part, index) => [part.source, index]))
    const wanted = new Set<number>()
    for (const part of work.missing) {
        const before = placeNear(cut.parts, part.index, -1, places)
        const after = placeNear(cut.parts, part.index, 1, places)
        if (before !== undefined) wanted.add(before)
        // The parts that left the note between the two neighbors: the old text of this place.
        for (let at = (before ?? -1) + 1; at < (after ?? record.parts.length); at += 1) {
            const old = record.parts[at]
            if (old !== undefined && !present.has(old.source) && wanted.size < MOST_EXAMPLES) {
                wanted.add(at)
            }
        }
        if (after !== undefined) wanted.add(after)
        if (wanted.size >= MOST_EXAMPLES) break
    }
    return [...wanted]
        .sort((left, right) => left - right)
        .flatMap((at) => {
            const part = record.parts[at]
            return part === undefined
                ? []
                : [{ source: textOfKey(part.source), translation: part.text }]
        })
}

/** The longest text that shows a term, and the most text of all that go with one request. */
const LONGEST_TERM_TEXT = 160
const MOST_TERM_TEXT = 3000

/** The words of a text that can be a term: no small word, no mark. */
function termsIn(text: string): Set<string> {
    const plain = text.replace(/<[^<>]*>/gu, ' ').toLowerCase()
    return new Set(plain.match(/\p{L}{4,}/gu) ?? [])
}

/**
 * The present translations that show the words of a piece of a long note: the
 * short texts with the words that the piece uses most, each word one time.
 */
export function termsFor(parts: readonly Part[], record: TranslationRecord): Example[] {
    const uses = new Map<string, number>()
    for (const { text } of parts) {
        for (const word of termsIn(text)) uses.set(word, (uses.get(word) ?? 0) + 1)
    }
    const own = new Set(parts.map(({ key }) => key))
    const known = record.parts
        .filter(({ source }) => source.length <= LONGEST_TERM_TEXT && !own.has(source))
        .map((part) => ({
            part,
            words: [...termsIn(part.source)].filter((word) => uses.has(word))
        }))
    const shown = new Set<string>()
    const examples: Example[] = []
    let size = 0
    for (;;) {
        let best: (typeof known)[number] | undefined
        let most = 0
        for (const one of known) {
            const gain = one.words.reduce(
                (sum, word) => sum + (shown.has(word) ? 0 : (uses.get(word) ?? 0)),
                0
            )
            const worth = gain / (one.part.source.length + 20)
            if (gain > 1 && worth > most) {
                best = one
                most = worth
            }
        }
        if (best === undefined) return examples
        size += best.part.source.length + best.part.text.length
        if (size > MOST_TERM_TEXT) return examples
        for (const word of best.words) shown.add(word)
        examples.push({ source: textOfKey(best.part.source), translation: best.part.text })
    }
}

function placeNear(
    parts: readonly Part[],
    index: number,
    step: 1 | -1,
    places: ReadonlyMap<string, number>
): number | undefined {
    for (let at = index + step; at >= 0 && at < parts.length; at += step) {
        const place = places.get(parts[at]?.key ?? '')
        if (place !== undefined) return place
    }
    return undefined
}

/** The record with new translations in it, in the order of the present note. */
export function withTexts(
    record: TranslationRecord,
    cut: CutNote | undefined,
    added: readonly PartTranslation[]
): TranslationRecord {
    const known = new Map<string, PartTranslation>()
    for (const part of [...record.parts, ...added]) {
        if (known.get(part.source)?.by === 'hand') continue
        known.set(part.source, part)
    }
    if (cut === undefined) return { ...record, parts: [...known.values()] }
    const parts: PartTranslation[] = []
    for (const { key } of cut.parts) {
        const part = known.get(key)
        if (part !== undefined) parts.push(part)
    }
    // A part that left the note stays until the note is complete: it is the example of the new text.
    if (parts.length < cut.parts.length) {
        const present = new Set(parts.map((part) => part.source))
        return {
            ...record,
            parts: [...known.values()].filter(
                (part) =>
                    present.has(part.source) || !cut.parts.some(({ key }) => key === part.source)
            )
        }
    }
    return { ...record, parts }
}
