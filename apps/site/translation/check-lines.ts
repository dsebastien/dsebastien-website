import { countsOf, difference, shown, type Pair } from './check-tree.ts'
import { wikilinksOf } from '../../plugin/src/publishing/links.ts'

// The second count, on the bytes of the two notes and with no parser. Without
// the translations of the quotes, both notes have the same number of lines, so
// line 12 of one is line 12 of the other: the signs at the start of a line
// must be the same, and each group of lines must hold the same links, code,
// comments, tags and ids. It sees what the parser reads in another way than
// the eye does.

/** What the start of a line says. */
interface Line {
    /** The signs at its start, without the text. */
    readonly start: string
    readonly text: string
}

const START =
    /^(?:[ \t>]*(?:\[![^[\]\n]*\][+-]?)?)(?:(?:[-*+]|\d{1,9}[.)])(?=[ \t]|$)[ \t]*)*(?:\[[^\]\n]\](?=[ \t]|$)[ \t]*)?(?:#{1,6}(?=[ \t]|$)[ \t]*)?/u

function lineOf(raw: string): Line {
    const start = START.exec(raw)?.[0] ?? ''
    return { start, text: raw.slice(start.length) }
}

/** The rule that the signs at the start of a line belong to. */
function ruleOf(one: string, two: string): string {
    const only = (sign: RegExp): boolean =>
        (sign.exec(one)?.[0] ?? '') !== (sign.exec(two)?.[0] ?? '')
    if (only(/#+/u)) return 'headings'
    if (only(/\[!.*/u)) return 'callouts'
    if (only(/>[\s>]*/u)) return 'quote'
    return 'lists'
}

/** True for each line that is in a block of code, with the lines of its fences. */
function codeLines(lines: readonly string[]): boolean[] {
    let fence: { sign: string; length: number; depth: number } | undefined
    return lines.map((line) => {
        const depth = (/^[ \t>]*/u.exec(line)?.[0].match(/>/gu) ?? []).length
        if (fence !== undefined && depth < fence.depth) fence = undefined
        const sign = /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*(`{3,}|~{3,})(.*)$/u.exec(line)
        const [, run = '', rest = ''] = sign ?? []
        if (fence === undefined) {
            if (sign === null || (run.startsWith('`') && rest.includes('`'))) return false
            fence = { sign: run.charAt(0), length: run.length, depth }
            return true
        }
        if (run.startsWith(fence.sign) && run.length >= fence.length && rest.trim() === '') {
            fence = undefined
        }
        return true
    })
}

/** The parts of a text that keep their bytes, found with expressions only. */
function atomsOf(lines: readonly string[]): Map<string, string[]> {
    const atoms = new Map<string, string[]>()
    const add = (rule: string, values: readonly string[]): void => {
        atoms.set(rule, [...(atoms.get(rule) ?? []), ...values])
    }
    let text = lines.join('\n')
    const take = (rule: string, form: RegExp): void => {
        add(rule, text.match(form) ?? [])
        text = text.replaceAll(form, ' ')
    }
    take('code', /(?<!`)(`+)(?!`)[^`](?:[\s\S]*?[^`])??\1(?!`)|(?<!`)`[^`\n]`(?!`)/gu)
    take('comments', /<!--[\s\S]*?-->|%%[\s\S]*?%%/gu)
    for (const line of text.split('\n')) {
        for (const { start, end, embed } of wikilinksOf(line)) {
            const [target = '', ...parts] = line.slice(start, end - 2).split('|')
            // The text after the bar can change, a size cannot.
            const sizes = embed ? parts.filter((part) => /^\s*\d+(?:x\d+)?\s*$/u.test(part)) : []
            add(embed ? 'embeds' : 'links', [
                `${[target.replace(/\\$/u, ''), ...sizes].join('|')}]]`
            ])
        }
    }
    text = text.replaceAll(/!?\[\[[^\n]*?\]\]/gu, ' ')
    take('links', /\]\([^()\n]*(?:\([^()\n]*\)[^()\n]*)*\)/gu)
    // The signs of the sentence after an address are no part of it.
    take('links', /https?:\/\/[^\s<>\])"»]*[^\s<>\])"».,;:!?*_'’]/gu)
    take('html', /<\/?[A-Za-z][^<>\n]*>/gu)
    take('footnotes', /\[\^[^\]\s]+\]/gu)
    add('footnotes', text.match(/\^\[/gu) ?? [])
    take('tags', /(?<=^|[\s(])#(?=[\p{L}\p{N}_/-]*[\p{L}_])[\p{L}\p{N}_/-]+/gmu)
    take('ids', /(?<=^|\s)\^[A-Za-z0-9-]+[ \t]*$/gmu)
    add('marks', text.match(/==/gu) ?? [])
    add('math', text.match(/\$\$/gu) ?? [])
    return atoms
}

const NAMES: Readonly<Record<string, string>> = {
    code: 'inline code',
    comments: 'comments',
    embeds: 'embeds',
    links: 'links',
    html: 'HTML tags',
    footnotes: 'footnotes',
    tags: 'tags',
    ids: 'block ids',
    marks: 'highlights',
    math: 'math signs'
}

/** The text without the given parts, which are in the order of the text. */
export function withoutParts(
    text: string,
    parts: readonly { readonly start: number; readonly end: number }[]
): string {
    let kept = ''
    let at = 0
    for (const { start, end } of parts.toSorted((one, two) => one.start - two.start)) {
        kept += text.slice(at, Math.max(at, start))
        at = Math.max(at, end)
    }
    return kept + text.slice(at)
}

/**
 * Compares the lines of two texts.
 *
 * @param source the body of the source
 * @param result the body of the result without the translations of its quotes
 * @param firstLine the number of the line before the body, in the source
 */
export function compareLines(
    { report }: Pair,
    source: string,
    result: string,
    firstLine: number
): void {
    const before = source.split('\n')
    const after = result.split('\n')
    const where = (index: number): string => `source line ${String(firstLine + index + 1)}`
    if (before.length !== after.length) {
        const at = before.findIndex(
            (line, index) => lineOf(line).start !== lineOf(after[index] ?? '').start
        )
        report.refuse(
            'lines',
            where(at === -1 ? Math.min(before.length, after.length) - 1 : at),
            `The source has ${String(before.length)} lines, the result has ${String(after.length)} without the translations of its quotes.`
        )
        return
    }
    const code = codeLines(before)
    const otherCode = codeLines(after)
    // A rule that the tree already refused needs no second finding.
    const known = new Set(
        report.findings.filter(({ level }) => level === 'refuse').map(({ rule }) => rule)
    )
    const refuse = (rule: string, index: number, message: string): void => {
        if (!known.has(rule)) report.refuse(rule, where(index), message)
    }
    let group: number[] = []
    const endGroup = (): void => {
        const first = group[0]
        if (first === undefined) return
        const one = atomsOf(group.map((index) => before[index] ?? ''))
        const two = atomsOf(group.map((index) => after[index] ?? ''))
        group = []
        for (const rule of new Set([...one.keys(), ...two.keys()])) {
            const { missing, added } = difference(one.get(rule) ?? [], two.get(rule) ?? [])
            if (missing.length === 0 && added.length === 0) continue
            refuse(
                rule,
                first,
                `The ${NAMES[rule] ?? rule} differ in a count on the bytes: the source has ${shown(missing.join(' '))}, the result has ${shown(added.join(' '))}.`
            )
        }
    }
    before.forEach((line, index) => {
        const other = after[index] ?? ''
        if (code[index] !== otherCode[index]) {
            endGroup()
            refuse(
                'code',
                index,
                `The line ${shown(line)} became ${shown(other)}: a block of code starts or ends elsewhere.`
            )
            return
        }
        if (code[index] === true) {
            endGroup()
            return
        }
        const one = lineOf(line)
        const two = lineOf(other)
        const blank = one.text.trim() === ''
        if (blank !== (two.text.trim() === '')) {
            refuse(
                blank ? 'added' : 'empty',
                index,
                `The line ${shown(line)} became ${shown(other)}.`
            )
        } else if (one.start !== two.start) {
            refuse(
                ruleOf(one.start, two.start),
                index,
                `The signs at the start of the line changed: ${shown(line)} became ${shown(other)}.`
            )
        }
        if (
            one.text.startsWith('|') &&
            /^\|[\s:|-]+\|?\s*$/u.test(one.text) &&
            one.text !== two.text
        ) {
            refuse(
                'tables',
                index,
                `The line under the head of a table changed: ${shown(line)} became ${shown(other)}.`
            )
        }
        if (blank) endGroup()
        else group.push(index)
    })
    endGroup()
}

/** The marks that a program can leave in a text. */
const LEFTOVERS: readonly RegExp[] = [
    /<\/?\s*[A-Za-z]{1,3}\d+\s*\/?\s*>/gu,
    /&lt;\/?\s*[A-Za-z]{1,3}\d+\s*\/?\s*&gt;/gu,
    /⟦[^⟧]*⟧|〚[^〛]*〛|\{\{[^{}\n]*\}\}|\[\[\[|\]\]\]|__[A-Z]+_?\d+__/gu,
    // Control signs, signs with no width, private signs and the sign of a broken byte.
    /(?![\t\n\r])[\p{Cc}\p{Co}\u200b\u200e\u200f\u2028\u2029\u2060-\u2064\ufeff\ufff9-\ufffd]/gu
]

/** Looks for the marks of a program that only the result has. */
export function findLeftovers({ report }: Pair, source: string, result: string): void {
    for (const form of LEFTOVERS) {
        const before = countsOf(source.match(form) ?? [])
        for (const [mark, count] of countsOf(result.match(form) ?? [])) {
            if (count <= (before.get(mark) ?? 0)) continue
            const line = result.slice(0, result.indexOf(mark)).split('\n').length
            const written =
                mark.length === 1
                    ? `U+${(mark.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`
                    : mark
            report.refuse(
                'leftover',
                `${report.prefix}result line ${String(line)}`,
                `A mark of a program is left in the text: ${shown(written)}.`
            )
        }
    }
}
