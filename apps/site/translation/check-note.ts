import { BlockCheck } from './check-blocks.ts'
import { compareCanvases } from './check-canvas.ts'
import { compareLines, findLeftovers, withoutParts } from './check-lines.ts'
import { compareProperties, compareValues, splitNote } from './check-properties.ts'
import {
    Report,
    Text,
    type Finding,
    type Language,
    type Pair,
    type Switches
} from './check-tree.ts'

// One check from its start to its end. `check.ts` is its public face; a
// measure on real notes calls it with a rule turned off.

export interface CheckInput {
    /** The public text of the source: Markdown with properties, or the JSON of a canvas. */
    readonly source: string
    readonly result: string
    readonly from: Language
    readonly to: Language
    readonly kind: 'note' | 'canvas'
    /** The name of the note type (`quotes`, `own-articles`…): it says whose words a block quote holds. */
    readonly noteType?: string
}

/** Compares two Markdown texts: a note, or the text of a card of a canvas. */
function compareMarkdown(pair: Pair, isNote: boolean): void {
    const { source, result } = pair
    if (isNote && !compareProperties(pair)) return
    const blocks = new BlockCheck(pair)
    blocks.compare()
    const body = (note: string): { text: string; start: number } => {
        const text = isNote ? splitNote(note).body : note
        return { text, start: note.length - text.length }
    }
    const before = body(source.raw)
    const after = body(result.raw)
    compareLines(
        pair,
        before.text,
        withoutParts(
            after.text,
            blocks.added.map(({ start, end }) => ({
                start: start - after.start,
                end: end - after.start
            }))
        ),
        source.lineAt(before.start) - 1
    )
}

/** Every finding of a check. */
export function findingsOf(input: CheckInput, switches: Switches): readonly Finding[] {
    const report = new Report()
    const { from, to, noteType } = input
    const pairOf = (source: string, result: string): Pair => ({
        source: new Text(source),
        result: new Text(result),
        from,
        to,
        noteType,
        switches,
        report
    })
    // A byte order mark is no part of the text, and the parser does not count it.
    const [source = '', result = ''] = [input.source, input.result].map((text) =>
        text.replace(/^\uFEFF/u, '')
    )
    if (input.source.startsWith('\uFEFF') !== input.result.startsWith('\uFEFF')) {
        report.refuse('properties', 'line 1', 'The byte order mark is on one side only.')
    }
    if (input.kind === 'note') {
        const pair = pairOf(source, result)
        findLeftovers(pair, source, result)
        compareMarkdown(pair, true)
        report.refuseSeveralShort()
        return report.findings
    }
    const none = pairOf('', '')
    for (const text of compareCanvases(none, source, result)) {
        report.heading = ''
        if (text.kind === 'label') {
            findLeftovers(none, text.source, text.result)
            compareValues(none, text.source, text.result, `label of ${text.where}`, false)
            continue
        }
        report.prefix = `text of ${text.where}, `
        const pair = pairOf(text.source, text.result)
        findLeftovers(pair, text.source, text.result)
        compareMarkdown(pair, false)
        report.prefix = ''
    }
    report.refuseSeveralShort()
    return report.findings
}
