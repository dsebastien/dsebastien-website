import type { Part } from './parts.ts'
import type { Language } from './source.ts'
import type { AnswerForm } from './instructions.ts'

// A request: the parts of one note, a piece of a long note, or several short
// notes together. The instructions cost about 3,000 tokens per request, so
// short notes share them.

/** The parts of one note in a request. */
export interface Segment {
    readonly noteId: string
    /** What the model sees of the note: its name and its type. */
    readonly title: string
    readonly noteType?: string
    readonly parts: readonly Part[]
    /** What stands before the parts in the note, when it is not in the request: source texts only. */
    readonly before?: readonly string[]
    /** The present translation of the texts around the parts: the example after a change (decision 11). */
    readonly examples?: readonly Example[]
}

/** A text of the note that has its translation already. */
export interface Example {
    readonly source: string
    readonly translation: string
}

export interface RequestPlan {
    readonly from: Language
    readonly to: Language
    readonly segments: readonly Segment[]
}

/** The most text of a request with several notes, in characters of the source: about 3,500 tokens. */
export const LARGEST_REQUEST = 9000
/**
 * The most text of one note in one request. Above it, a note goes in pieces:
 * the first one alone, and the others after it with its terms as examples, or
 * a term changes between two pieces. One note in a hundred is longer than that.
 */
export const LARGEST_NOTE = 24_000
/** The most notes of one request: when one is refused, only its parts go again. */
export const MOST_NOTES = 12

/** The characters of a part that a request counts: the text and what stands around it. */
export function sizeOf(parts: readonly Part[]): number {
    return parts.reduce((sum, part) => sum + part.text.length + 12, 0)
}

/** Cuts the parts of a note into pieces that a request can hold, at a heading when one is near. */
export function piecesOf(parts: readonly Part[], largest = LARGEST_NOTE): Part[][] {
    if (sizeOf(parts) <= largest) return parts.length === 0 ? [] : [[...parts]]
    const pieces: Part[][] = []
    let piece: Part[] = []
    let size = 0
    for (const part of parts) {
        const length = sizeOf([part])
        const isNear = size > largest * 0.7 && part.kind === 'heading'
        if (piece.length > 0 && (size + length > largest || isNear)) {
            pieces.push(piece)
            piece = []
            size = 0
        }
        piece.push(part)
        size += length
    }
    if (piece.length > 0) pieces.push(piece)
    return pieces
}

/** The requests for the segments of one direction: a long note or a piece of it alone, and short notes together. */
export function packed(
    segments: readonly Segment[],
    from: Language,
    to: Language,
    largest = LARGEST_REQUEST
): RequestPlan[] {
    const plans: RequestPlan[] = []
    let open: Segment[] = []
    let size = 0
    const close = (): void => {
        if (open.length > 0) plans.push({ from, to, segments: open })
        open = []
        size = 0
    }
    for (const segment of segments) {
        const length = sizeOf(segment.parts)
        if (size + length > largest || open.length >= MOST_NOTES) close()
        open.push(segment)
        size += length
    }
    close()
    return plans
}

/** A text on one line: a part is one line of the request. */
function line(text: string): string {
    return text.replace(/\s*\n\s*/gu, ' ')
}

/** What the model reads for a request: the parts have the numbers 1, 2, 3 in the whole request. */
export function messageOf({ segments }: RequestPlan): string {
    let number = 0
    return segments
        .map((segment) => {
            const type = segment.noteType === undefined ? '' : ` (${segment.noteType})`
            const head = [`# Note: ${line(segment.title)}${type}`]
            for (const text of segment.before ?? []) head.push(`before: ${line(text)}`)
            for (const { source, translation } of segment.examples ?? []) {
                head.push(`# Already translated: ${line(source)} => ${line(translation)}`)
            }
            const parts = segment.parts.map((part) => {
                number += 1
                return `[${String(number)} ${part.kind}] ${line(part.text)}`
            })
            return [...head, ...parts].join('\n')
        })
        .join('\n\n')
}

/** The form of an answer, for the service: one form for every request, so that it is made one time. */
export const ANSWER_SCHEMA = {
    type: 'object',
    properties: { parts: { type: 'array', items: { type: 'string' } } },
    required: ['parts'],
    additionalProperties: false
} as const

/** An answer that cannot be read: the request goes again. */
export class AnswerError extends Error {}

/** The translations of a request: for each note, the text of each part that the answer has. */
export function readAnswer(
    plan: RequestPlan,
    answer: string,
    form: Exclude<AnswerForm, 'whole'> = 'strings'
): Map<string, Map<number, string>> {
    const start = answer.indexOf('{')
    const end = answer.lastIndexOf('}')
    let data: unknown
    try {
        data = JSON.parse(answer.slice(start, end + 1))
    } catch {
        throw new AnswerError('the answer is not JSON')
    }
    const list = typeof data === 'object' && data !== null && 'parts' in data ? data.parts : null
    if (!Array.isArray(list)) throw new AnswerError('the answer has no list of parts')
    const byNumber = new Map<number, string>()
    for (const item of list as unknown[]) {
        const read = form === 'strings' ? readString(item) : readObject(item)
        if (read === undefined) throw new AnswerError('a part of the answer has no number')
        if (byNumber.has(read.number)) {
            throw new AnswerError(`the answer has the part ${String(read.number)} two times`)
        }
        byNumber.set(read.number, read.text)
    }
    const result = new Map<string, Map<number, string>>()
    let number = 0
    for (const segment of plan.segments) {
        const texts = result.get(segment.noteId) ?? new Map<number, string>()
        for (const part of segment.parts) {
            number += 1
            const text = byNumber.get(number)
            if (text !== undefined) texts.set(part.index, text)
        }
        result.set(segment.noteId, texts)
    }
    return result
}

function readString(item: unknown): { number: number; text: string } | undefined {
    if (typeof item !== 'string') return undefined
    const match = /^\s*\[?(\d+)[^|\]]*[|\]]\s?([\s\S]*)$/u.exec(item)
    return match === null ? undefined : { number: Number(match[1]), text: match[2] ?? '' }
}

function readObject(item: unknown): { number: number; text: string } | undefined {
    if (typeof item !== 'object' || item === null) return undefined
    const { id, text } = item as { id?: unknown; text?: unknown }
    return typeof id === 'number' && typeof text === 'string' ? { number: id, text } : undefined
}
