import remarkObsidian from '@quartz-community/remark-obsidian'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

// The reading of a note for the check of a translation: the tree of the
// parser of the site, the raw bytes of each node, and the findings. The check
// compares bytes wherever the contract says "the same bytes", so a node is
// always read with its slice of the text.

export type Language = 'en' | 'fr'

export type Level = 'refuse' | 'doubt'

export interface Finding {
    /** A short name of the rule. */
    readonly rule: string
    /** 'refuse': the translation is not shown. 'doubt': shown, listed for a person. */
    readonly level: Level
    /** Where: the line in the source and/or the result, and the heading above it. */
    readonly where: string
    /** What is wrong, in one plain sentence, with the two values. */
    readonly message: string
}

/** A node of the Markdown tree, as loose as the parser makes it. */
export interface Node {
    readonly type: string
    readonly value?: string
    readonly children?: readonly Node[]
    readonly position?: {
        readonly start: { readonly offset?: number }
        readonly end: { readonly offset?: number }
    }
    readonly [key: string]: unknown
}

/** The parser of the site (`markup.ts`): `remark-obsidian` with its legacy preset. */
const PARSER = unified().use(remarkParse).use(remarkObsidian)

/** One text with its tree and its lines. */
export class Text {
    readonly raw: string
    readonly tree: Node
    readonly #lineStarts: number[] = [0]

    constructor(raw: string) {
        this.raw = raw
        this.tree = PARSER.parse(raw) as unknown as Node
        for (let at = raw.indexOf('\n'); at !== -1; at = raw.indexOf('\n', at + 1)) {
            this.#lineStarts.push(at + 1)
        }
    }

    /** The number of the line (from 1) of an offset. */
    lineAt(offset: number): number {
        let low = 0
        let high = this.#lineStarts.length - 1
        while (low < high) {
            const middle = Math.ceil((low + high) / 2)
            if ((this.#lineStarts[middle] ?? 0) <= offset) low = middle
            else high = middle - 1
        }
        return low + 1
    }

    /** The bytes of a node. */
    slice(node: Node): string {
        return this.raw.slice(startOf(node), endOf(node))
    }

    line(node: Node): number {
        return this.lineAt(startOf(node))
    }
}

export function startOf(node: Node): number {
    return node.position?.start.offset ?? 0
}

export function endOf(node: Node): number {
    return node.position?.end.offset ?? 0
}

export function childrenOf(node: Node): readonly Node[] {
    return node.children ?? []
}

/** A text property of a node. */
export function stringOf(node: Node, key: string): string {
    const value = node[key]
    return typeof value === 'string' ? value : ''
}

/** Every node under a node, in the order of the text. */
export function* nodesIn(node: Node): Generator<Node> {
    for (const child of childrenOf(node)) {
        yield child
        yield* nodesIn(child)
    }
}

/** A value for a message: on one line, and not too long. */
export function shown(value: string, length = 90): string {
    const line = value.replaceAll(/\s*\n\s*/gu, ' ⏎ ')
    return `"${line.length > length ? `${line.slice(0, length)}…` : line}"`
}

/** How often each value is in a list. */
export function countsOf(values: readonly string[]): Map<string, number> {
    const counts = new Map<string, number>()
    for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
    return counts
}

/** The values that only the first list has and the ones that only the second list has, each as often as it is too many. */
export function difference(
    source: readonly string[],
    result: readonly string[]
): { missing: string[]; added: string[] } {
    const left = countsOf(source)
    const added: string[] = []
    for (const value of result) {
        const count = left.get(value) ?? 0
        if (count > 0) left.set(value, count - 1)
        else added.push(value)
    }
    const missing = [...left].flatMap(([value, count]) => Array<string>(count).fill(value))
    return { missing, added }
}

/** How many short texts that did not change are too many for names. */
const SEVERAL = 3

/** The findings of a check, with the place that is compared now. */
export class Report {
    readonly findings: Finding[] = []
    /** The doubts about a short text that did not change: one can be a name, several are not. */
    readonly short: Finding[] = []
    /** Set for the text of a card of a canvas or of a property: it stands before each place. */
    prefix = ''
    /** The heading above the place. */
    heading = ''

    /** The place of a pair of lines. */
    place(sourceLine: number | undefined, resultLine: number | undefined): string {
        const parts = [
            sourceLine === undefined ? '' : `source line ${String(sourceLine)}`,
            resultLine === undefined ? '' : `result line ${String(resultLine)}`
        ].filter((part) => part !== '')
        const heading = this.heading === '' ? '' : `, under ${shown(this.heading, 60)}`
        return `${this.prefix}${parts.join(', ')}${heading}`
    }

    add(level: Level, rule: string, where: string, message: string): void {
        this.findings.push({ rule, level, where, message })
    }

    refuse(rule: string, where: string, message: string): void {
        this.add('refuse', rule, where, message)
    }

    doubt(rule: string, where: string, message: string): void {
        this.add('doubt', rule, where, message)
    }

    /** A doubt about a short text, which `refuseSeveralShort()` counts at the end. */
    doubtShort(rule: string, where: string, message: string): void {
        const finding: Finding = { rule, level: 'doubt', where, message }
        this.findings.push(finding)
        this.short.push(finding)
    }

    /** Refuses a note with several short texts that did not change. */
    refuseSeveralShort(): void {
        const [first] = this.short
        if (first === undefined || this.short.length < SEVERAL) return
        this.refuse(
            first.rule,
            first.where,
            `${String(this.short.length)} short texts did not change. ${first.message}`
        )
    }

    /** True when the rule already refused something. */
    refused(rule: string): boolean {
        return this.findings.some((one) => one.rule === rule && one.level === 'refuse')
    }
}

/** The parts of the check that a measure on real notes can turn off. No caller of the site sets them. */
export interface Switches {
    /** The rule of the language: off, a note can be checked against itself. */
    readonly language: boolean
    /** The refusal of a quote with no translation after it. */
    readonly quoteTranslation: boolean
}

export const ALL_RULES: Switches = { language: true, quoteTranslation: true }

/** What the comparison of two texts knows. */
export interface Pair {
    readonly source: Text
    readonly result: Text
    readonly from: Language
    readonly to: Language
    readonly noteType: string | undefined
    readonly switches: Switches
    readonly report: Report
}
