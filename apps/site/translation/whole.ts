import type { CutNote } from './parts.ts'
import { MarksError } from './marks.ts'

// The other method that the prototype compares: the whole note as one text
// with marks. The model keeps the lines and their signs itself.

export interface WholeNote {
    readonly text: string
    restore(answer: string): string
}

/** What the model sees of a text that stays: the signs of the lines. Everything else is a mark. */
const SIGNS = /^(?:[ \t]*(?:#{1,6}|[-*+]|\d{1,9}[.)]|>|\[[ xX]\]|\[![\w|-]+\][+-]?)?[ \t]*)*$/u

/** The body of a note as one text, each mark with a number of its own in the note. */
export function wholeOf(cut: CutNote): WholeNote {
    const sources = new Map<number, string>()
    const around = new Map<number, { before: string; after: string; inner: string; bare: string }>()
    const writes = new Map<number, (text: string) => string>()
    let number = 0
    const block = (text: string): string => {
        number += 1
        sources.set(number, text)
        return `<b${String(number)}/>`
    }
    const text = cut.pieces
        .map((piece) => {
            if (typeof piece === 'string') {
                // The empty lines and the signs are shown; a run of other lines is one mark.
                return piece
                    .split(/(\n+)/u)
                    .map((part) => (/^\n*$/u.test(part) || SIGNS.test(part) ? part : block(part)))
                    .join('')
            }
            const source = cut.sourceOf(piece.part)
            if (source === undefined) return ''
            const first = number
            number += source.marks.length
            for (const [index, mark] of source.marks.entries()) {
                const at = first + index + 1
                if (mark.kind !== 'around') sources.set(at, mark.source)
                else if (mark.bare === undefined) {
                    around.set(at, { ...mark, bare: '' })
                } else {
                    const { target, bar } = mark.bare
                    around.set(at, {
                        before: `[[${target}${bar}`,
                        after: ']]',
                        inner: mark.inner,
                        bare: `[[${target}]]`
                    })
                }
            }
            const shown = source.text.replace(
                /(<\/?[akx])(\d+)(\/?>)/gu,
                (_, open: string, digits: string, close: string) =>
                    `${open}${String(first + Number(digits))}${close}`
            )
            if (piece.write('a') === 'a') return shown
            // A text inside of other signs (a property in quotes).
            number += 1
            writes.set(number, piece.write)
            return `<t${String(number)}>${shown}</t${String(number)}>`
        })
        .join('')
    const restore = (answer: string): string => {
        const seen = new Set<number>()
        const use = (digits: string): number => {
            const at = Number(digits)
            if (seen.has(at)) throw new MarksError(`the mark ${digits} is there two times`)
            seen.add(at)
            return at
        }
        let result = answer.replace(
            /<k(\d+)>[\s\S]*?<\/k\1>|<[xb](\d+)\/>/gu,
            (_, k?: string, x?: string) => {
                const source = sources.get(use(k ?? x ?? ''))
                if (source === undefined)
                    throw new MarksError(`the mark ${k ?? x ?? ''} is not known`)
                return source
            }
        )
        for (const letter of ['a', 't'] as const) {
            const pair = new RegExp(
                `<${letter}(\\d+)>((?:(?!<${letter}\\d)[\\s\\S])*?)</${letter}\\1>`,
                'gu'
            )
            for (let before = ''; before !== result;) {
                before = result
                result = result.replace(pair, (_, digits: string, inside: string) => {
                    const at = use(digits)
                    const write = writes.get(at)
                    if (write !== undefined) return write(inside)
                    const mark = around.get(at)
                    if (mark === undefined) throw new MarksError(`the mark ${digits} is not known`)
                    if (mark.bare !== '' && inside === mark.inner) return mark.bare
                    return `${mark.before}${inside}${mark.after}`
                })
            }
        }
        for (const at of [...sources.keys(), ...around.keys(), ...writes.keys()]) {
            if (!seen.has(at)) throw new MarksError(`the mark ${String(at)} is missing`)
        }
        return result
    }
    return { text, restore }
}
