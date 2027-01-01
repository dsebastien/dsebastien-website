import {
    childrenOf,
    difference,
    endOf,
    nodesIn,
    shown,
    startOf,
    stringOf,
    type Node,
    type Pair
} from './check-tree.ts'
import { diagramForm, isDiagram } from './check-diagram.ts'
import { isSentenceOf, languageOf, measure, sentencesOf, wordsOf } from './check-language.ts'
import {
    compareLeaf,
    findSourceLanguage,
    judgeUnchanged,
    likeness,
    type Place,
    type Unchanged
} from './check-leaf.ts'
import { compareNumbers } from './check-numbers.ts'
import { PART, partsOf, proseOf } from './check-prose.ts'
import {
    calloutType,
    isQuoteBlock,
    itemOwnerOf,
    ownerOf,
    paragraphsOf,
    quotedText,
    textBlocksOf,
    TRANSLATION
} from './check-quotes.ts'
import { wikilinksOf } from '../../plugin/src/publishing/links.ts'

// The comparison of the blocks of two notes (points 2 to 6 of the contract):
// the two trees side by side. The translation of a quote is the one block that
// only the result has: it leaves the tree before the comparison.

/** The rule and the name of each kind of block. */
const KINDS: Readonly<Record<string, readonly [rule: string, name: string]>> = {
    heading: ['headings', 'heading'],
    paragraph: ['', 'paragraph'],
    list: ['lists', 'list'],
    listItem: ['lists', 'list item'],
    table: ['tables', 'table'],
    tableRow: ['tables', 'table row'],
    tableCell: ['tables', 'table cell'],
    callout: ['callouts', 'callout'],
    calloutTitle: ['callouts', 'callout title'],
    blockquote: ['quote', 'quote'],
    code: ['code', 'code block'],
    math: ['math', 'math block'],
    html: ['html', 'HTML block'],
    comment: ['comments', 'comment'],
    thematicBreak: ['rules', 'rule'],
    footnoteDefinition: ['footnotes', 'footnote'],
    definition: ['links', 'link definition']
}

function kindOf(node: Node): { rule: string; name: string } {
    const [rule = '', name = node.type] = KINDS[node.type] ?? []
    return { rule, name }
}

/** An HTML comment is a comment, not HTML of the page. */
function typeOf(node: Node): string {
    return node.type === 'html' && (node.value ?? '').trimStart().startsWith('<!--')
        ? 'comment'
        : node.type
}

/** Above this size of the table of the alignment, only the two ends are compared. */
const ALIGNMENT_LIMIT = 250_000

/** A place in the order of two lists: a pair, or a block of one side only. */
interface Step {
    readonly source: Node | undefined
    readonly result: Node | undefined
}

export class BlockCheck {
    readonly #pair: Pair
    /** The translations of the quotes of the result, with the empty line before each: the bytes that only it has. */
    readonly added: { start: number; end: number }[] = []
    #unchanged: Unchanged[] = []
    /** The heading above the place, after the headings that hold it. */
    #headings: { level: number; text: string }[] = []

    constructor(pair: Pair) {
        this.#pair = pair
    }

    /** Compares the two notes. */
    compare(): void {
        const { source, result, report } = this.#pair
        for (const node of nodesIn(source.tree)) {
            if (node.type === 'callout' && calloutType(node) === TRANSLATION) {
                report.refuse(
                    'quote',
                    report.place(source.line(node), undefined),
                    'The source holds a callout of the type "translation".'
                )
            }
        }
        this.#compareChildren(source.tree, result.tree)
        this.#endSection()
    }

    #place(source: Node | undefined, result: Node | undefined): string {
        const { report } = this.#pair
        return report.place(
            source === undefined ? undefined : this.#pair.source.line(source),
            result === undefined ? undefined : this.#pair.result.line(result)
        )
    }

    /** Judges the pieces of the section that ends here. */
    #endSection(): void {
        judgeUnchanged(this.#pair, this.#unchanged)
        this.#unchanged = []
    }

    #leaf(source: Node, result: Node, place: Omit<Place, 'where'> = {}): void {
        const unchanged = compareLeaf(this.#pair, source, result, {
            ...place,
            where: this.#place(source, result)
        })
        if (unchanged !== undefined) this.#unchanged.push(unchanged)
    }

    /** The blocks of a parent of the result, with the translations of the quotes apart. */
    #withoutTranslations(parent: Node): { blocks: Node[]; translations: Map<Node, Node> } {
        const blocks: Node[] = []
        const translations = new Map<Node, Node>()
        const children = childrenOf(parent)
        children.forEach((child, index) => {
            if (child.type !== 'callout' || calloutType(child) !== TRANSLATION) {
                blocks.push(child)
                return
            }
            const { raw } = this.#pair.result
            const before = blocks.at(-1)
            const followsQuote = before !== undefined && isQuoteBlock(before)
            const endsItem = parent.type === 'listItem' && index === children.length - 1
            const owner = followsQuote ? before : endsItem ? parent : undefined
            const between = before === undefined ? '' : raw.slice(endOf(before), startOf(child))
            const lineEnds = between.split('\n').length - 1
            // The translation with the line ends before it: what the source does not have.
            const start = before === undefined ? startOf(child) : endOf(before)
            this.added.push({ start, end: endOf(child) })
            if (owner === undefined || translations.has(owner)) {
                this.#pair.report.refuse(
                    'quote',
                    this.#place(undefined, child),
                    `A translation follows no quote: ${shown(this.#pair.result.slice(child))}.`
                )
                return
            }
            if (lineEnds !== (followsQuote ? 2 : 1) || !/^[\s>]*$/u.test(between)) {
                this.#pair.report.refuse(
                    'quote',
                    this.#place(undefined, child),
                    followsQuote
                        ? 'The translation of a quote does not stand after one empty line.'
                        : 'The translation of a quoted item has an empty line before it.'
                )
            }
            translations.set(owner, child)
        })
        return { blocks, translations }
    }

    #compareChildren(source: Node, result: Node): void {
        const left = childrenOf(source).filter(({ type }) => type !== 'yaml')
        const { blocks, translations } = this.#withoutTranslations(result)
        const right = blocks.filter(({ type }) => type !== 'yaml')
        if (source.type === 'listItem') {
            const kept = this.#compareQuotedItem(source, result, translations.get(result))
            if (kept && left.length === 1 && right.length === 1) return
        }
        const steps = this.#align(left, right)
        let before: Node | undefined
        for (const step of steps) {
            // A link card over many lines: `[`, an empty line, then its title.
            const inCard =
                before !== undefined && /(?:^|\n|\))\[\s*$/u.test(this.#pair.source.slice(before))
            before = step.source
            if (step.source?.type === 'heading') {
                this.#endSection()
                const text = partsOf(step.source, this.#pair.source).text.trim()
                const level = Number(step.source['depth'])
                this.#headings = [
                    ...this.#headings.filter((heading) => heading.level < level),
                    { level, text }
                ]
                this.#pair.report.heading = text
            }
            if (step.source !== undefined && step.result !== undefined) {
                if (inCard && step.source.type === 'paragraph') {
                    this.#leaf(step.source, step.result, { block: true, card: true })
                    continue
                }
                this.#comparePair(step.source, step.result, translations.get(step.result))
            } else {
                this.#report(step)
            }
        }
        this.#compareOrder(steps)
    }

    /** A block that only one side has. */
    #report({ source, result }: Step): void {
        const { report } = this.#pair
        const node = source ?? result
        if (node === undefined) return
        const { rule, name } = kindOf(node)
        const text = source === undefined ? this.#pair.result : this.#pair.source
        const where = this.#place(source, result)
        if (source === undefined) {
            report.refuse(
                rule === '' ? 'added' : rule,
                where,
                `The result has a ${name} that the source does not have: ${shown(text.slice(node))}.`
            )
        } else {
            report.refuse(
                rule === '' ? 'missing' : rule,
                where,
                `The ${name} ${shown(text.slice(node))} of the source is missing.`
            )
        }
    }

    /** How little two blocks of one kind look like each other: 0 for the same form. */
    #distance(source: Node, result: Node): number {
        const one = this.#pair.source.slice(source)
        const two = this.#pair.result.slice(result)
        if (one === two) return 0
        const fixed = (slice: string): string[] =>
            slice.match(/\[\[[^\]|\\]*|\]\([^)]*\)|`[^`]+`|\d+|[#^][\w/-]+/gu) ?? []
        const { missing, added } = difference(fixed(one), fixed(two))
        const size = Math.abs(Math.log((two.length + 8) / (one.length + 8)))
        return (
            0.1 +
            Math.min(0.9, 0.3 * (missing.length + added.length)) +
            Math.min(0.5, 0.4 * size) -
            Math.min(0.09, 0.03 * likeness(one, two))
        )
    }

    /** The two lists of blocks side by side. */
    #align(left: readonly Node[], right: readonly Node[]): Step[] {
        const pairs = (): Step[] => left.map((source, index) => ({ source, result: right[index] }))
        const sameTypes = (one: Node | undefined, two: Node | undefined): boolean =>
            one !== undefined && two !== undefined && typeOf(one) === typeOf(two)
        if (left.length === right.length && left.every((node, at) => sameTypes(node, right[at]))) {
            return pairs()
        }
        // What is the same at the two ends needs no table.
        const sameForm = (one: Node | undefined, two: Node | undefined): boolean =>
            one !== undefined &&
            two !== undefined &&
            sameTypes(one, two) &&
            this.#distance(one, two) < 0.35
        let start = 0
        while (sameForm(left[start], right[start])) start += 1
        let end = 0
        while (
            end < Math.min(left.length, right.length) - start &&
            sameForm(left.at(-1 - end), right.at(-1 - end))
        ) {
            end += 1
        }
        const one = left.slice(start, left.length - end)
        const two = right.slice(start, right.length - end)
        const middle: Step[] =
            one.length * two.length > ALIGNMENT_LIMIT
                ? [
                      ...one.map((source) => ({ source, result: undefined })),
                      ...two.map((result) => ({ source: undefined, result }))
                  ]
                : this.#alignMiddle(one, two)
        return [
            ...left.slice(0, start).map((source, index) => ({ source, result: right[index] })),
            ...middle,
            ...left
                .slice(left.length - end)
                .map((source, index) => ({ source, result: right[right.length - end + index] }))
        ]
    }

    /** The alignment with the lowest cost: a block of one side only costs 1. */
    #alignMiddle(one: readonly Node[], two: readonly Node[]): Step[] {
        const width = two.length + 1
        const costs = new Float64Array((one.length + 1) * width)
        const at = (row: number, column: number): number => costs[row * width + column] ?? 0
        const distances = new Float64Array(one.length * two.length).fill(Infinity)
        for (let row = one.length; row >= 0; row -= 1) {
            for (let column = two.length; column >= 0; column -= 1) {
                if (row === one.length || column === two.length) {
                    costs[row * width + column] = one.length - row + (two.length - column)
                    continue
                }
                const source = one[row]
                const result = two[column]
                if (
                    source !== undefined &&
                    result !== undefined &&
                    typeOf(source) === typeOf(result)
                ) {
                    distances[row * two.length + column] = this.#distance(source, result)
                }
                costs[row * width + column] = Math.min(
                    1 + at(row + 1, column),
                    1 + at(row, column + 1),
                    (distances[row * two.length + column] ?? Infinity) + at(row + 1, column + 1)
                )
            }
        }
        const steps: Step[] = []
        let row = 0
        let column = 0
        while (row < one.length || column < two.length) {
            const cost = at(row, column)
            const pair =
                row < one.length && column < two.length
                    ? (distances[row * two.length + column] ?? Infinity) + at(row + 1, column + 1)
                    : Infinity
            if (pair <= cost + 1e-9) {
                steps.push({ source: one[row], result: two[column] })
                row += 1
                column += 1
            } else if (row < one.length && 1 + at(row + 1, column) <= cost + 1e-9) {
                steps.push({ source: one[row], result: undefined })
                row += 1
            } else {
                steps.push({ source: undefined, result: two[column] })
                column += 1
            }
        }
        return steps
    }

    /** Two neighbors of one kind that look like each other crosswise: they can have changed places. */
    #compareOrder(steps: readonly Step[]): void {
        const last = new Map<string, Step>()
        for (const step of steps) {
            const { source, result } = step
            if (source === undefined || result === undefined) continue
            if (!['heading', 'paragraph', 'listItem'].includes(source.type)) continue
            const before = last.get(source.type)
            last.set(source.type, step)
            if (before?.source === undefined || before.result === undefined) continue
            const texts = [before.source, source].map((node) => proseOf(node, this.#pair.source))
            const others = [before.result, result].map((node) => proseOf(node, this.#pair.result))
            const [one = '', two = ''] = texts
            const [oneResult = '', twoResult = ''] = others
            if (one === two || likeness(one, oneResult) > 0 || likeness(two, twoResult) > 0)
                continue
            if (likeness(one, twoResult) === 0 || likeness(two, oneResult) === 0) continue
            this.#pair.report.doubt(
                source.type === 'heading' ? 'headings' : 'missing',
                this.#place(before.source, before.result),
                `Two neighbors can have changed places: ${shown(oneResult.trim(), 50)} and ${shown(twoResult.trim(), 50)}.`
            )
        }
    }

    #comparePair(source: Node, result: Node, translation: Node | undefined): void {
        const { report } = this.#pair
        const where = this.#place(source, result)
        const sourceSlice = this.#pair.source.slice(source)
        const resultSlice = this.#pair.result.slice(result)
        if (isQuoteBlock(source)) {
            this.#compareQuote(source, result, translation)
            return
        }
        switch (typeOf(source)) {
            case 'heading':
                if (source['depth'] !== result['depth']) {
                    report.refuse(
                        'headings',
                        where,
                        `The level of the heading ${shown(report.heading)} changed from ${String(source['depth'])} to ${String(result['depth'])}.`
                    )
                }
                this.#leaf(source, result, { block: true, title: source['depth'] === 1 })
                return
            case 'paragraph':
                this.#leaf(source, result, { block: true })
                return
            case 'calloutTitle':
            case 'tableCell':
                this.#leaf(source, result)
                return
            case 'list':
                this.#compareList(source, result)
                return
            case 'listItem':
                this.#compareTask(source, result)
                this.#compareChildren(source, result)
                return
            case 'callout':
                this.#compareCallout(source, result)
                return
            case 'table':
                this.#compareTable(source, result)
                return
            case 'footnoteDefinition':
                if (source['label'] !== result['label']) {
                    report.refuse(
                        'footnotes',
                        where,
                        `The name of a footnote changed from ${shown(stringOf(source, 'label'))} to ${shown(stringOf(result, 'label'))}.`
                    )
                }
                this.#compareChildren(source, result)
                return
            case 'code':
                this.#compareCode(source, result)
                return
            case 'html':
                this.#compareHtml(source, result)
                return
            case 'comment':
            case 'math':
            case 'definition':
            case 'thematicBreak': {
                if (sourceSlice === resultSlice) return
                const { rule, name } = kindOf({ type: typeOf(source) })
                report.refuse(
                    rule,
                    where,
                    `The ${name} ${shown(sourceSlice)} became ${shown(resultSlice)}.`
                )
                return
            }
            default:
                this.#leaf(source, result)
        }
    }

    #compareList(source: Node, result: Node): void {
        const { report } = this.#pair
        const where = this.#place(source, result)
        if (source['ordered'] !== result['ordered'] || source['start'] !== result['start']) {
            const kind = (list: Node): string =>
                list['ordered'] === true
                    ? `a list from ${String(list['start'])}`
                    : 'a list of points'
            report.refuse('lists', where, `${kind(source)} became ${kind(result)}.`)
        }
        this.#compareChildren(source, result)
    }

    #compareTask(source: Node, result: Node): void {
        const task = (item: Node): string => {
            const data = item['data']
            return typeof data === 'object' && data !== null && 'taskChar' in data
                ? `[${String(data.taskChar)}]`
                : 'no task'
        }
        if (task(source) === task(result)) return
        this.#pair.report.refuse(
            'lists',
            this.#place(source, result),
            `The state of a task changed from ${task(source)} to ${task(result)}.`
        )
    }

    /** The mark of a callout as the note writes it: `[!note]-`. */
    #marker(callout: Node, slice: string): string {
        return /\[!([^\]]*)\]([+-]?)/u.exec(slice)?.[0] ?? calloutType(callout)
    }

    #compareCallout(source: Node, result: Node): void {
        const { report } = this.#pair
        const before = this.#marker(source, this.#pair.source.slice(source))
        const after = this.#marker(result, this.#pair.result.slice(result))
        if (before !== after) {
            report.refuse(
                'callouts',
                this.#place(source, result),
                `The callout ${shown(before)} became ${shown(after)}.`
            )
        }
        this.#compareChildren(source, result)
    }

    #compareTable(source: Node, result: Node): void {
        const { report } = this.#pair
        const columns = (table: Node): string => JSON.stringify(table['align'])
        if (columns(source) !== columns(result)) {
            report.refuse(
                'tables',
                this.#place(source, result),
                `The columns of the table changed from ${columns(source)} to ${columns(result)}.`
            )
        }
        for (const step of this.#align(childrenOf(source), childrenOf(result))) {
            if (step.source === undefined || step.result === undefined) {
                this.#report(step)
                continue
            }
            const cells = childrenOf(step.source)
            const others = childrenOf(step.result)
            if (cells.length !== others.length) {
                report.refuse(
                    'tables',
                    this.#place(step.source, step.result),
                    `A row has ${String(cells.length)} cell(s) in the source and ${String(others.length)} in the result.`
                )
                continue
            }
            cells.forEach((cell, index) => {
                const other = others[index]
                if (other !== undefined) this.#leaf(cell, other)
            })
        }
    }

    #compareCode(source: Node, result: Node): void {
        const { report, switches } = this.#pair
        const before = this.#pair.source.slice(source)
        const after = this.#pair.result.slice(result)
        if (before === after) return
        const where = this.#place(source, result)
        if (!isDiagram(source['lang']) || !isDiagram(result['lang'])) {
            const lines = after.split('\n')
            const changed = before.split('\n').findIndex((line, index) => line !== lines[index])
            report.refuse(
                'code',
                where,
                changed === -1
                    ? `The code block has more lines: ${shown(lines.slice(before.split('\n').length).join('\n'))}.`
                    : `The code ${shown(before.split('\n')[changed] ?? '')} became ${shown(lines[changed] ?? '')}.`
            )
            return
        }
        const form = diagramForm(source.value ?? '')
        const other = diagramForm(result.value ?? '')
        const at = form.findIndex((line, index) => line !== other[index])
        if (at !== -1 || form.length !== other.length) {
            report.refuse(
                'diagram',
                where,
                `The diagram changed outside its labels: ${shown((source.value ?? '').split('\n')[at] ?? '')} became ${shown((result.value ?? '').split('\n')[at === -1 ? form.length : at] ?? '')}.`
            )
            return
        }
        for (const { level, message } of compareNumbers(
            { text: source.value ?? '', targets: '' },
            { text: result.value ?? '', targets: '' },
            this.#pair.from,
            this.#pair.to
        )) {
            report.add(level, 'numbers', where, message)
        }
        if (switches.language && isSentenceOf(result.value ?? '', this.#pair.from)) {
            report.doubt(
                'language',
                where,
                'The labels of the diagram are in the language of the source.'
            )
        }
    }

    /** A block of raw HTML: its tags keep their bytes, the text between them can change. */
    #compareHtml(source: Node, result: Node): void {
        const { report } = this.#pair
        const where = this.#place(source, result)
        // The text of code, of a style and of a script is code.
        const TAG =
            /<!--[\s\S]*?-->|<(pre|code|script|style|svg|math|textarea)\b[\s\S]*?<\/\1\s*>|<\/?[A-Za-z][^>]*>/giu
        const before = this.#pair.source.slice(source)
        const after = this.#pair.result.slice(result)
        if (before === after && !this.#pair.switches.language) return
        const tags = before.match(TAG) ?? []
        const others = after.match(TAG) ?? []
        if (tags.join('\n') !== others.join('\n')) {
            const { missing, added } = difference(tags, others)
            report.refuse(
                'html',
                where,
                `The HTML changed: the source has ${shown(missing.join(' '))}, the result has ${shown(added.join(' '))}.`
            )
            return
        }
        const texts = before.replaceAll(TAG, PART).split(PART)
        const otherTexts = after.replaceAll(TAG, PART).split(PART)
        texts.forEach((text, index) => {
            const other = otherTexts[index] ?? ''
            if (/\p{L}/u.test(text) !== /\p{L}/u.test(other)) {
                report.refuse(
                    /\p{L}/u.test(text) ? 'empty' : 'added',
                    where,
                    `The text in the HTML changed from ${shown(text)} to ${shown(other)}.`
                )
            }
            const targets = (line: string): string[] =>
                wikilinksOf(line).map(({ linkPath }) => linkPath)
            const links = difference(targets(text), targets(other))
            if (links.missing.length > 0 || links.added.length > 0) {
                report.refuse('links', where, `A link in the HTML changed: ${shown(text)}.`)
            }
            for (const { level, message } of compareNumbers(
                { text, targets: '' },
                { text: other, targets: '' },
                this.#pair.from,
                this.#pair.to
            )) {
                report.add(level, 'numbers', where, message)
            }
        })
        findSourceLanguage(this.#pair, otherTexts.join('\n'), texts.join('\n'), { where })
    }

    /** A block quote: the words of another person stay, and their translation follows. */
    #compareQuote(source: Node, result: Node, translation: Node | undefined): void {
        const { report, noteType } = this.#pair
        const text = this.#pair.source
        const where = this.#place(source, result)
        const owner = ownerOf(source, text, noteType)
        const same = text.slice(source) === this.#pair.result.slice(result)
        if (owner === 'author' || (owner === 'unclear' && translation === undefined)) {
            if (translation !== undefined) {
                report.refuse(
                    'quote',
                    this.#place(source, translation),
                    `A translation follows a quote with the words of the author of the note: ${shown(text.slice(source))}.`
                )
            }
            if (owner === 'unclear') {
                report.doubt(
                    'quote',
                    where,
                    `The quote can hold the words of another person, and it has no translation after it: ${shown(text.slice(source))}.`
                )
            }
            if (source.type === 'callout') this.#compareCallout(source, result)
            else this.#compareChildren(source, result)
            return
        }
        if (owner === 'unclear') {
            report.doubt(
                'quote',
                where,
                `The quote can hold the words of the author of the note, and it has a translation after it: ${shown(text.slice(source))}.`
            )
        }
        if (!same) {
            report.refuse(
                'quote',
                where,
                `The original text of a quote changed: ${shown(text.slice(source))} became ${shown(this.#pair.result.slice(result))}.`
            )
        }
        const original = quotedText(source, (node) => proseOf(node, text))
        this.#compareTranslation(
            source,
            original,
            paragraphsOf(source, text, (node) => proseOf(node, text)),
            translation,
            where
        )
    }

    /**
     * A list item whose whole text is a quote, with its translation at its
     * end. Returns true when its text stays in its language.
     */
    #compareQuotedItem(source: Node, result: Node, translation: Node | undefined): boolean {
        const { report } = this.#pair
        const headings = this.#headings.map(({ text }) => text).toReversed()
        const { owner, quoted } = itemOwnerOf(source, this.#pair.source, headings)
        const where = this.#place(source, translation ?? result)
        const [first] = childrenOf(source)
        const [other] = childrenOf(result)
        if (owner === 'author' || first === undefined || other === undefined) {
            if (translation === undefined) return false
            report.refuse(
                'quote',
                where,
                `A translation follows a list item that is no quote of another person: ${shown(this.#pair.source.slice(source))}.`
            )
            return true
        }
        if (owner === 'unclear') {
            report.doubt(
                'quote',
                where,
                `The list item can be a quote of another person, and it has ${translation === undefined ? 'no' : 'a'} translation after it: ${shown(this.#pair.source.slice(source))}.`
            )
            if (translation === undefined) return false
        }
        const before = this.#pair.source.slice(first)
        const after = this.#pair.result.slice(other)
        if (before !== after) {
            report.refuse(
                'quote',
                where,
                `The original text of a quote changed: ${shown(before)} became ${shown(after)}.`
            )
        }
        this.#compareTranslation(source, quoted, { text: 1, unclear: 0 }, translation, where)
        return true
    }

    /** The translation of a quote: there when the quote needs one, in its form, with its text. */
    #compareTranslation(
        source: Node,
        original: string,
        paragraphs: { readonly text: number; readonly unclear: number },
        translation: Node | undefined,
        where: string
    ): void {
        const { report, from, to, switches } = this.#pair
        const words = original.replaceAll(PART, ' ').replaceAll(/https?:\/\/\S+/gu, ' ')
        const count = wordsOf(words).length
        const language = languageOf(words)
        const sourceSlice = this.#pair.source.slice(source)
        if (translation === undefined) {
            if (count === 0 || language === to || !switches.quoteTranslation) return
            const measured = measure(words)
            // A name or a text with a little of both languages: nobody can tell from its words.
            const sure = count >= 3 && measured[to] <= measured[from]
            report.add(
                sure ? 'refuse' : 'doubt',
                'quote',
                where,
                `The quote ${shown(sourceSlice)} has no translation after it.`
            )
            return
        }
        const place = this.#place(source, translation)
        const slice = this.#pair.result.slice(translation)
        if (count === 0 || language === to) {
            report.refuse(
                'quote',
                place,
                count === 0
                    ? `A translation follows a quote with no words: ${shown(sourceSlice)}.`
                    : `A translation follows a quote that is already in the language of the translation: ${shown(sourceSlice)}.`
            )
        }
        const title = to === 'fr' ? 'Traduction' : 'Translation'
        const firstLine = (slice.split('\n')[0] ?? '').trimEnd()
        if (firstLine !== `> [!${TRANSLATION}] ${title}`) {
            report.refuse(
                'quote',
                place,
                `The translation of a quote starts with ${shown(firstLine)} and not with ${shown(`> [!${TRANSLATION}] ${title}`)}.`
            )
        }
        const allowed = new Set([
            'paragraph',
            'text',
            'break',
            'strong',
            'emphasis',
            'calloutTitle',
            // A quote can be a list: its translation is the same list.
            ...[...nodesIn(source)].map(({ type }) => type).filter((type) => /^list/u.test(type))
        ])
        for (const node of nodesIn(translation)) {
            if (allowed.has(node.type)) continue
            report.refuse(
                'quote',
                place,
                `The translation of a quote holds more than text: ${shown(this.#pair.result.slice(node))}.`
            )
        }
        const blocks = textBlocksOf(translation)
        const text = blocks.map((node) => proseOf(node, this.#pair.result)).join('\n')
        if (wordsOf(text).length === 0) {
            report.refuse(
                'empty',
                place,
                `The translation of the quote ${shown(sourceSlice)} is empty.`
            )
            return
        }
        const most = paragraphs.text + paragraphs.unclear
        if (blocks.length < Math.max(1, paragraphs.text) || blocks.length > Math.max(1, most)) {
            report.refuse(
                'quote',
                place,
                `The quote has ${String(paragraphs.text)} paragraph(s) of text, its translation has ${String(blocks.length)}.`
            )
        }
        for (const { level, message } of compareNumbers(
            { text: words, targets: partsOf(source, this.#pair.source).text },
            { text, targets: '' },
            from,
            to
        )) {
            report.add(level, 'numbers', place, message)
        }
        const flat = (value: string): string =>
            value.replaceAll(/[\s"“”«»\u00a0\u202f]+/gu, ' ').trim()
        if (switches.language) {
            if (count >= 3 && flat(text) === flat(words)) {
                report.refuse(
                    'quote',
                    place,
                    `The translation of a quote is its original: ${shown(flat(text))}.`
                )
            } else if (
                languageOf(text) === from ||
                sentencesOf(text).some((sentence) => isSentenceOf(sentence, from))
            ) {
                report.refuse(
                    'quote',
                    place,
                    `The translation of a quote is in the language of the source: ${shown(flat(text))}.`
                )
            }
        }
        const ratio = flat(text).length / Math.max(20, flat(words).length)
        if (ratio < 0.35 || ratio > 3) {
            report.add(
                ratio < 0.25 ? 'refuse' : 'doubt',
                'quote',
                place,
                `The translation of a quote has ${String(flat(text).length)} letters, the quote has ${String(flat(words).length)}.`
            )
        }
    }
}
