import { childrenOf, difference, shown, type Language, type Node, type Pair } from './check-tree.ts'
import {
    isSentenceOf,
    isTitle,
    languageOf,
    looksForgotten,
    measure,
    sentencesOf,
    wordsOf
} from './check-language.ts'
import { compareNumbers } from './check-numbers.ts'
import { elementsOf, PART, partsOf, type Parts } from './check-prose.ts'

// The comparison of one block that holds text: a paragraph, a heading, a
// cell, the title of a callout, the value of a property, a label of a canvas.

/** The note types of a work: its name stays in its language (point 8 of the contract). */
const WORKS: ReadonlySet<string> = new Set([
    'movies',
    'tv-shows',
    'tv-seasons',
    'anime',
    'board-games',
    'board-game-items',
    'video-games',
    'book-notes',
    'literature-notes',
    'highlights',
    'poems',
    'own-poems',
    'own-stories',
    'own-books',
    'quotes',
    'own-quotes',
    'persons',
    'music-works',
    'music-artists',
    'guitar-arrangements'
])

/** What a block is, for the rules that depend on it. */
export interface Place {
    /** Where it is, for a finding. */
    readonly where: string
    /** The name of a note or of a work can stay in its language here. */
    readonly title?: boolean
    /** The title of a page of another site: it can stay in its language too. */
    readonly card?: boolean
    /** The bytes of the two blocks can have block ids and link cards: they are blocks of a note. */
    readonly block?: boolean
}

const BLOCK_ID = /(?:^|\s)\^([A-Za-z0-9-]+)\s*$/u

/** The line of a link card: the keyword is code for the site, never a word. */
const KEYWORD = /^[ \t>]*(LINKS?:?)(?=\s|$)/u

/** The signs of Markdown that a reader sees when the parser did not read them. */
const SIGNS = [
    '**',
    '==',
    '~~',
    '`',
    '[[',
    ']]',
    '](',
    '![',
    '%%',
    '$$',
    '[^',
    '[!',
    '\\n'
] as const

function lists(missing: readonly string[], added: readonly string[]): string {
    const list = (values: readonly string[]): string =>
        values.length === 0
            ? 'nothing'
            : values
                  .slice(0, 6)
                  .map((one) => shown(one))
                  .join(', ')
    return `the source has ${list(missing)}, the result has ${list(added)}`
}

function countOf(text: string, sign: string): number {
    return text.split(sign).length - 1
}

/**
 * The words of a text that a translation often keeps: the long words, by
 * their first consonants (`examples` and `exemples`).
 */
function stems(text: string): Set<string> {
    return new Set(
        wordsOf(text)
            .filter((word) => word.length >= 5)
            .map((word) =>
                word
                    .toLowerCase()
                    .normalize('NFD')
                    .replaceAll(/[\p{M}aeiouy]/gu, '')
                    .slice(0, 4)
            )
            .filter((stem) => stem.length >= 3)
    )
}

/** How many long words two texts share: names, and the words that the two languages write alike. */
export function likeness(source: string, result: string): number {
    const one = stems(source)
    return [...stems(result)].filter((stem) => one.has(stem)).length
}

/** The text without the differences that no reader sees: the white space and the signs around it. */
function folded(text: string): string {
    return text
        .replaceAll('’', "'")
        .replaceAll(/[\s\u00a0\u202f]+/gu, ' ')
        .trim()
}

/** Compares the parts that keep their bytes. */
function compareParts(pair: Pair, source: Parts, result: Parts, where: string): void {
    const { report } = pair
    const links = difference(source.links, result.links)
    if (links.missing.length > 0 || links.added.length > 0) {
        report.refuse('links', where, `The links differ: ${lists(links.missing, links.added)}.`)
    } else {
        const labels = difference(source.labelled, result.labelled)
        if (labels.missing.length > 0) {
            report.refuse(
                'links',
                where,
                `A link lost its text: ${shown(labels.missing[0] ?? '')}.`
            )
        }
    }
    if (source.embeds.join('\n') !== result.embeds.join('\n')) {
        const { missing, added } = difference(source.embeds, result.embeds)
        report.refuse(
            'embeds',
            where,
            missing.length === 0 && added.length === 0
                ? `The embeds have another order: ${shown(result.embeds.join(' '))} for ${shown(source.embeds.join(' '))}.`
                : `The embeds differ: ${lists(missing, added)}.`
        )
    } else {
        source.alternatives.forEach((alternative, index) => {
            if (alternative.trim() !== '' && (result.alternatives[index] ?? '').trim() === '') {
                report.refuse(
                    'empty',
                    where,
                    `The text of an image is gone: ${shown(alternative)}.`
                )
            }
        })
    }
    const same: [string, string, readonly string[], readonly string[]][] = [
        ['code', 'inline code', source.code, result.code],
        ['math', 'math', source.math, result.math],
        ['comments', 'comments', source.comments, result.comments],
        ['tags', 'tags', source.tags, result.tags],
        ['footnotes', 'footnote references', source.footnotes, result.footnotes],
        ['html', 'HTML tags', elementsOf(source.html), elementsOf(result.html)],
        ['marks', 'color signs of the highlights', source.signs, result.signs]
    ]
    for (const [rule, name, before, after] of same) {
        const { missing, added } = difference(before, after)
        if (missing.length > 0 || added.length > 0) {
            report.refuse(rule, where, `The ${name} differ: ${lists(missing, added)}.`)
        }
    }
    if (source.inlineFootnotes !== result.inlineFootnotes) {
        report.refuse(
            'footnotes',
            where,
            `The source has ${String(source.inlineFootnotes)} footnote(s) in the text, the result has ${String(result.inlineFootnotes)}.`
        )
    }
    for (const mark of ['strong', 'emphasis', 'delete', 'highlight'] as const) {
        if (source.marks[mark] === result.marks[mark]) continue
        const name = {
            strong: 'bold',
            emphasis: 'italic',
            delete: 'struck',
            highlight: 'highlighted'
        }
        report.refuse(
            'marks',
            where,
            `The source has ${String(source.marks[mark])} ${name[mark]} part(s), the result has ${String(result.marks[mark])}.`
        )
    }
    for (const sign of SIGNS) {
        const before = countOf(source.literal, sign)
        const after = countOf(result.literal, sign)
        if (before === after) continue
        report.refuse(
            sign === '%%' ? 'comments' : sign === '`' ? 'code' : 'marks',
            where,
            `The sign ${shown(sign)} shows as text ${String(after)} time(s) in the result and ${String(before)} time(s) in the source.`
        )
    }
    const emoji = /\p{Extended_Pictographic}/gu
    const faces = difference(source.text.match(emoji) ?? [], result.text.match(emoji) ?? [])
    if (faces.missing.length > 0 || faces.added.length > 0) {
        report.doubt('marks', where, `The emojis differ: ${lists(faces.missing, faces.added)}.`)
    }
}

/** The usual length of a translation for one letter of its source. */
const GROWTH: Readonly<Record<Language, number>> = { fr: 1.12, en: 0.9 }

/** Compares how much text there is: an empty part, a part that is much shorter or longer. */
function compareLength(pair: Pair, source: Parts, result: Parts, where: string): void {
    const { report } = pair
    const before = wordsOf(source.text).length
    const after = wordsOf(result.text).length
    if (before > 0 && after === 0) {
        report.refuse('empty', where, `The translation of ${shown(folded(source.text))} is empty.`)
        return
    }
    const proseBefore = wordsOf(source.prose).length
    const proseAfter = wordsOf(result.prose).length
    if (proseBefore > 0 && proseAfter === 0) {
        report.add(
            proseBefore >= 3 ? 'refuse' : 'doubt',
            'empty',
            where,
            `The text around the links is gone: ${shown(folded(source.prose.replaceAll(PART, ' ')))}.`
        )
        return
    }
    if (proseBefore === 0 && proseAfter > 0) {
        report.add(
            proseAfter >= 3 ? 'refuse' : 'doubt',
            'added',
            where,
            `The result has the text ${shown(folded(result.prose.replaceAll(PART, ' ')))}, the source has none.`
        )
        return
    }
    const one = folded(source.prose).length
    const two = folded(result.prose).length
    if (one < 60 && two < 120) return
    const ratio = two / Math.max(one, 20) / GROWTH[pair.to]
    const sentences = sentencesOf(source.prose).length - sentencesOf(result.prose).length
    const sizes = `${String(one)} letters in the source, ${String(two)} in the result`
    if (ratio < 0.4) {
        report.refuse('missing', where, `A part of the text is missing: ${sizes}.`)
    } else if (ratio < 0.6 || (sentences > 0 && ratio < 0.8)) {
        report.doubt('missing', where, `A part of the text can be missing: ${sizes}.`)
    } else if (ratio > 3.5) {
        report.refuse('added', where, `The result has much more text: ${sizes}.`)
    } else if (ratio > 2) {
        report.doubt('added', where, `The result can have more text: ${sizes}.`)
    }
}

/** A text in quotation marks. */
const QUOTED = /["“«„]([^"“”«»„]+)["”»]|(?<=[\s(])'([^'\n]+)'(?=[\s.,;:!?)]|$)/gu

/** An address, with its scheme or not: its words are no text. */
const ADDRESS = /https?:\/\/\S+|(?<![\p{L}\p{N}])[\w-]+(?:\.[\w-]+)+\/\S*/gu

/** The words of a text on one line, without the signs and the spaces that follow the language. */
function wordLine(text: string): string {
    return wordsOf(folded(text)).join(' ')
}

/** The text of each part in italic. */
function italicsOf(node: Node, text: Pair['source']): string[] {
    return childrenOf(node).flatMap((child) =>
        child.type === 'emphasis' ? [partsOf(child, text).text.trim()] : italicsOf(child, text)
    )
}

/** True when a text can be the title of a work: one sentence at most, and not a long one. */
function canBeTitle(text: string): boolean {
    return wordsOf(text).length <= 25 && !/[.!?…]["”»)]*\s+\p{Lu}/u.test(text.trim())
}

/** A word that says that the name of a work comes next, in the two languages. */
const WORK_NOUN =
    /(?<!\p{L})(?:articles?|papers?|books?|essays?|stud(?:y|ies)|thes[ie]s|reports?|posts?|talks?|videos?|podcasts?|films?|movies?|documentar(?:y|ies)|songs?|poems?|novels?|guides?|tutorials?|lectures?|interviews?|livres?|études?|essais?|thèses?|rapports?|billets?|conférences?|vidéos?|documentaires?|chansons?|poèmes?|romans?|tutoriels?|entretiens?|publications?)(?!\p{L})/iu

/** The words of this kind that the two languages write alike: a line with only them cannot change. */
const SAME_NOUN = /^(?:articles?|podcasts?|films?|guides?|interviews?|publications?)$/iu

/** The parts of a line around each colon. */
function* colonsOf(line: string): Generator<{ head: string; tail: string }> {
    for (const { index } of line.matchAll(/:(?=\s)/gu)) {
        const tail = line.slice(index + 1).split(PART, 1)[0] ?? ''
        yield { head: line.slice(0, index), tail }
    }
}

/**
 * The title of a work that a line names after a colon, with no quotation mark
 * and no italic: `Read this paper: The role of stress in …`. The words before
 * the colon say what it is and are translated, the title is the same.
 */
function namedWork(line: string, original: string): string | undefined {
    for (const { head, tail } of colonsOf(original)) {
        const clause = head.split(/[.!?;]\s/u).at(-1) ?? ''
        const title = tail.trim()
        const named = WORK_NOUN.test(clause) && /^[\p{Lu}\p{N}]/u.test(title)
        // A sentence ends with its dot, a title does not.
        if (!named || title.endsWith('.') || !canBeTitle(title)) continue
        for (const other of colonsOf(line)) {
            if (wordLine(other.tail) !== wordLine(title)) continue
            const translated = wordLine(other.head) !== wordLine(head)
            if (translated || SAME_NOUN.test(wordLine(head))) return other.tail
        }
    }
    return undefined
}

/** The texts of a block that can stay in the language of the source. */
interface Kept {
    /** The parts in italic of the source and of the result. */
    readonly italics: readonly string[]
    readonly originalItalics: readonly string[]
    /** The titles of the link cards that are written over many lines. */
    readonly cards: readonly string[]
}

/** A text of fewer words that did not change can be a name: `Rubbish in, rubbish out`. */
const SHORT = 6

/**
 * Looks for the source language in a text of the result: the whole text, each
 * of its sentences, then each text in quotation marks. The title of a work
 * stays in its language: in quotation marks, in italic, or after a colon, it
 * is a doubt at most when the words around it are translated. The text of a
 * link is no part of the prose.
 *
 * @param text the prose of the result
 * @param original the prose of the source
 */
export function findSourceLanguage(
    pair: Pair,
    text: string,
    original: string,
    place: Place,
    kept: Kept = { italics: [], originalItalics: [], cards: [] }
): void {
    const { from, report } = pair
    if (!pair.switches.language || place.card === true) return
    const name = from === 'en' ? 'English' : 'French'
    const without = (line: string, parts: readonly string[]): string =>
        parts.reduce(
            (rest, part) => (part === '' ? rest : rest.replaceAll(part, ` ${PART} `)),
            line
        )
    const plain = (line: string): string => line.replaceAll(ADDRESS, ' ').replaceAll(SLUG, ' ')
    const isOther = (line: string, before: string): boolean =>
        wordLine(line) !== '' && wordLine(line) !== wordLine(before)
    const doubtTitle = (title: string, kind: string): void => {
        if (!isSentenceOf(title, from) || isTitle(measure(title))) return
        report.doubt(
            'language',
            place.where,
            `A text ${kind} is still in ${name}: ${shown(folded(title))}.`
        )
    }
    let prose = without(plain(text), kept.cards)
    let before = plain(original)
    const around = isOther(without(prose, kept.italics), without(before, kept.originalItalics))
    const sourceItalics = new Set(kept.originalItalics.map(wordLine))
    const italics = kept.italics.filter(
        (part) =>
            sourceItalics.has(wordLine(part)) &&
            (around ? canBeTitle(part) : wordsOf(part).length <= 10)
    )
    prose = without(prose, italics)
    before = without(before, kept.originalItalics)
    for (const part of italics) {
        if (!around || wordsOf(part).length > 10) doubtTitle(part, 'in italic')
    }
    const originalLines = before.split('\n')
    prose = prose
        .split('\n')
        .map((line, index) => {
            const title = namedWork(line, originalLines[index] ?? '')
            if (title === undefined) return line
            doubtTitle(title, 'after the name of a work')
            return line.replace(title, () => ` ${PART} `)
        })
        .join('\n')
    const unquoted = prose.replaceAll(QUOTED, ` ${PART} `)
    // A text that is a quote as a whole has no other words: it is read as it is.
    const hasOther =
        wordsOf(unquoted).length >= 3 ||
        (canBeTitle(prose) && isOther(unquoted, before.replaceAll(QUOTED, ` ${PART} `)))
    const own = hasOther ? unquoted : prose
    const clean = own.replaceAll(PART, ' ')
    const originalWords = ` ${wordLine(original)} `
    /** Reports a sentence of the source language. False when a worse one can still come. */
    const say = (sentence: string): boolean => {
        const title = place.title === true
        if (title && WORKS.has(pair.noteType ?? '')) return true
        const measured = measure(sentence)
        const inCapitals = isTitle(measured)
        // `The Lord of the Rings` is a name. `How to Build a Garden` can be a heading.
        if (inCapitals && measured.words <= 8 && !QUESTION.test(sentence)) return true
        const message = `The text is still in ${name}: ${shown(folded(sentence))}.`
        if (measured.words < SHORT && originalWords.includes(` ${wordLine(sentence)} `)) {
            report.doubtShort('language', place.where, message)
            return false
        }
        const level = inCapitals ? 'doubt' : 'refuse'
        report.add(
            title && /^(?:quotes|own-quotes)$/u.test(pair.noteType ?? '') ? 'doubt' : level,
            'language',
            place.where,
            message
        )
        return true
    }
    if (isSentenceOf(clean, from)) {
        say(clean)
        return
    }
    let isShort = false
    for (const sentence of sentencesOf(own)) {
        const words = sentence.replaceAll(PART, ' ')
        if (!isSentenceOf(words, from)) continue
        if (say(words)) return
        isShort = true
    }
    if (isShort) return
    if (folded(text) === folded(original)) {
        const measured = measure(clean)
        if (
            measured.words >= 4 &&
            measured[from] >= 2 &&
            measured[pair.to] === 0 &&
            !isTitle(measured)
        ) {
            say(clean)
            return
        }
        const forgotten = looksForgotten(clean, from, pair.to)
        if (forgotten !== undefined && place.title !== true) {
            report.add(
                forgotten === 'sure' ? 'refuse' : 'doubt',
                'language',
                place.where,
                `The text did not change: ${shown(folded(clean))}.`
            )
            return
        }
    }
    if (own === unquoted) {
        for (const [, double = '', single = ''] of prose.matchAll(QUOTED)) {
            doubtTitle(double === '' ? single : double, 'in quotation marks')
        }
    }
}

/** A name for a machine, such as `how-to-build-a-garden`. */
const SLUG = /(?<![\p{L}\p{N}])[\p{L}\p{N}]+(?:[-_][\p{L}\p{N}]+){2,}(?![\p{L}\p{N}])/gu

/** The title of a link card that is written over many lines: the line after a `[` that ends its line. */
const CARD_TITLE = /(?:^|\n|\))\[[ \t]*\n+([^\n]+)/gu

/** The first word of a heading that says what it explains. */
const QUESTION = /^\s*(?:how|why|what|when|where|getting|using)\b/iu

/** A piece of text that did not change, for the judgment of a whole section. */
export interface Unchanged {
    readonly text: string
    readonly where: string
}

/**
 * Compares two blocks of text. Returns the text when it did not change and no
 * rule refused it: many of them in a row are a section that was forgotten.
 */
export function compareLeaf(
    pair: Pair,
    source: Node,
    result: Node,
    place: Place
): Unchanged | undefined {
    const { report } = pair
    const { where } = place
    const before = partsOf(source, pair.source)
    const after = partsOf(result, pair.result)
    compareParts(pair, before, after, where)
    if (place.block === true) {
        const sourceSlice = pair.source.slice(source)
        const resultSlice = pair.result.slice(result)
        const id = BLOCK_ID.exec(sourceSlice)?.[1]
        const resultId = BLOCK_ID.exec(resultSlice)?.[1]
        if (id !== resultId) {
            report.refuse(
                'ids',
                where,
                `The block id is ${id === undefined ? 'none' : shown(`^${id}`)} in the source and ${resultId === undefined ? 'none' : shown(`^${resultId}`)} in the result.`
            )
        }
        const lines = sourceSlice.split('\n')
        const resultLines = resultSlice.split('\n')
        if (lines.length !== resultLines.length) {
            report.refuse(
                'lines',
                where,
                `The block has ${String(lines.length)} line(s) in the source and ${String(resultLines.length)} in the result.`
            )
        } else {
            const cards = lines.map((line) => KEYWORD.exec(line)?.[1] ?? '')
            const resultCards = resultLines.map((line) => KEYWORD.exec(line)?.[1] ?? '')
            if (cards.join('\n') !== resultCards.join('\n')) {
                report.refuse(
                    'links',
                    where,
                    `The keyword of a link card changed: ${shown(cards.join(' '))} became ${shown(resultCards.join(' '))}.`
                )
            }
        }
    }
    const withoutId = (text: string): string => text.trimEnd().replace(BLOCK_ID, '')
    for (const { level, message } of compareNumbers(
        {
            text: `${withoutId(before.text)}\n${before.alternatives.join('\n')}`,
            targets: before.targets
        },
        {
            text: `${withoutId(after.text)}\n${after.alternatives.join('\n')}`,
            targets: after.targets
        },
        pair.from,
        pair.to
    )) {
        report.add(level, 'numbers', where, message)
    }
    compareLength(pair, before, after, where)
    // A short text that did not change is still a piece of a section that did not change.
    const findings = (): number => report.findings.length - report.short.length
    const count = findings()
    const cardTitles = [...pair.result.slice(result).matchAll(CARD_TITLE)].map(
        ([, title = '']) => title
    )
    findSourceLanguage(pair, after.prose, before.prose, place, {
        italics: italicsOf(result, pair.result),
        originalItalics: italicsOf(source, pair.source),
        cards: cardTitles
    })
    for (const alternative of after.alternatives) {
        if (pair.switches.language && isSentenceOf(alternative, pair.from)) {
            report.doubt(
                'language',
                where,
                `The text of an image is in the language of the source: ${shown(alternative)}.`
            )
        }
    }
    const prose = folded(after.prose.replaceAll(PART, ' '))
    return findings() === count &&
        place.card !== true &&
        prose !== '' &&
        prose === folded(before.prose.replaceAll(PART, ' '))
        ? { text: prose, where }
        : undefined
}

/** Judges the pieces of a section that did not change, together. */
export function judgeUnchanged(pair: Pair, pieces: readonly Unchanged[]): void {
    if (!pair.switches.language || pieces.length === 0) return
    const first = pieces[0]?.where ?? ''
    const text = pieces.map((piece) => piece.text).join('\n')
    const measured = measure(text)
    const common = wordsOf(text).filter((word) => /^\p{Ll}{4,}$/u.test(word)).length
    const say = (level: 'refuse' | 'doubt'): void => {
        pair.report.add(
            level,
            'language',
            first,
            `${String(pieces.length)} piece(s) of text from here did not change: ${shown(folded(text))}.`
        )
    }
    if (
        pieces.length >= 2 &&
        measured.words >= 10 &&
        common >= 6 &&
        isSentenceOf(text, pair.from) &&
        !isTitle(measured)
    ) {
        say('refuse')
    } else if (common >= 8 && !isTitle(measured) && languageOf(text) !== pair.to) {
        say('doubt')
    }
}
