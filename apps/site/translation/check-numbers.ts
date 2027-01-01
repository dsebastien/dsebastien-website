import { difference, shown, type Language, type Level } from './check-tree.ts'

// The numbers of a block (point 7 of the contract): the same numbers on both
// sides, where each side can write a number as its language does. A number is
// read as the set of values that its signs can mean in its language, and a
// number of the source takes one number of the result with a common value.

/** A number of a text. */
interface NumberToken {
    readonly raw: string
    readonly start: number
    readonly end: number
    /** The values that it can have, in one form: no sign for the thousands, a point for the decimals. */
    readonly values: readonly string[]
    /** The size word after it: 1000 for `k` and `thousand`. */
    readonly scale: number | undefined
    readonly scaleRaw: string
    /** The groups of digits, for a number with a sign in it. */
    readonly parts: readonly string[]
}

const SPACE = '[ \\u00a0\\u202f\\u2009]'

/** The forms of a number, the longest first. */
const NUMBER = new RegExp(
    [
        String.raw`\d+(?:\.\d+){2,}`,
        String.raw`(?<!\d)\d{1,3}(?:,\d{3})+(?:\.\d+)?(?![\d,]*\d)`,
        String.raw`(?<!\d)\d{1,3}(?:(?:${SPACE}|['’])\d{3})+(?:[.,]\d+)?(?!\d)`,
        String.raw`\d+[.,]\d+(?![.,]\d)`,
        String.raw`(?<![\p{L}\p{N}.,])\.\d+`,
        String.raw`\d+`
    ].join('|'),
    'gu'
)

/** The size words of each language, and the letters that both use. */
const SCALES: Readonly<Record<Language, Readonly<Record<string, number>>>> = {
    en: { thousand: 1e3, thousands: 1e3, million: 1e6, millions: 1e6, billion: 1e9, billions: 1e9 },
    fr: { mille: 1e3, millier: 1e3, milliers: 1e3, million: 1e6, millions: 1e6, milliard: 1e9 }
}
const MORE_SCALES: Readonly<Record<Language, Readonly<Record<string, number>>>> = {
    en: { trillion: 1e12, trillions: 1e12, bn: 1e9 },
    fr: { milliards: 1e9, billion: 1e12, billions: 1e12, Md: 1e9, Mds: 1e9 }
}
const LETTERS: Readonly<Record<string, number>> = { k: 1e3, K: 1e3, M: 1e6, B: 1e9 }

const AFTER = new RegExp(`^(?:${SPACE}|-)?(\\p{L}+)(?![\\p{L}\\p{N}])`, 'u')

function scaleAfter(text: string, language: Language): { scale: number; raw: string } | undefined {
    const word = AFTER.exec(text)?.[1]
    if (word === undefined) return undefined
    const scale =
        SCALES[language][word.toLowerCase()] ??
        MORE_SCALES[language][word] ??
        MORE_SCALES[language][word.toLowerCase()] ??
        LETTERS[word]
    return scale === undefined ? undefined : { scale, raw: word }
}

function plain(digits: string): string {
    return digits.replace(/^0+(?=\d)/u, '')
}

/** The values of a number, as its language can mean them. */
function valuesOf(raw: string, language: Language): string[] {
    const only = raw.replaceAll(/[^\d.,]/gu, '')
    if (/^\d+(?:\.\d+){2,}$/u.test(raw)) {
        const grouped = /^\d{1,3}(?:\.\d{3}){2,}$/u.test(raw)
        return grouped && language === 'fr' ? [raw, plain(raw.replaceAll('.', ''))] : [raw]
    }
    if (/^\.\d+$/u.test(raw)) return [`0${raw}`]
    if (/^\d+$/u.test(only)) return [plain(only)]
    const thousands = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/u.test(only)
    if (
        thousands &&
        (language === 'en' || only.includes('.') || (only.match(/,/gu) ?? []).length > 1)
    ) {
        return [plain(only.replaceAll(',', ''))]
    }
    const decimal = plain(only.replace(',', '.'))
    // `1.234` can be a thousand in French, as it was written before.
    if (language === 'fr' && /^\d{1,3}\.\d{3}$/u.test(only)) {
        return [decimal, plain(only.replace('.', ''))]
    }
    return [decimal]
}

/** `24/7`, `24 h sur 24`, `7 jours/7`: one number each. */
function withoutIdioms(text: string): string {
    return text
        .replaceAll(
            /\b24\s*(?:h|heures?)?\s*(?:\/|sur)\s*24\b(?:\s*(?:h|heures?)\b)?/giu,
            (found) => `24${' '.repeat(found.length - 2)}`
        )
        .replaceAll(
            /\b7\s*(?:j|jours?)?\s*(?:\/|sur)\s*7\b(?:\s*(?:j|jours?)\b)?/giu,
            (found) => `7${' '.repeat(found.length - 1)}`
        )
}

function tokensOf(text: string, language: Language): NumberToken[] {
    return [...text.matchAll(NUMBER)].map((match) => {
        const raw = match[0]
        const end = match.index + raw.length
        const scale = scaleAfter(text.slice(end, end + 16), language)
        const parts = raw.match(/\d+/gu) ?? []
        return {
            raw,
            start: match.index,
            end,
            values: valuesOf(raw, language),
            scale: scale?.scale,
            scaleRaw: scale?.raw ?? '',
            parts: parts.length > 1 ? parts.map(plain) : []
        }
    })
}

/** The numbers that a word can say. Each language has the same order. */
const WORDS: Readonly<Record<Language, readonly (readonly [string, string])[]>> = {
    en: [
        ['0', 'zero|no|none'],
        ['1', 'one|once|first|single|an?|number one'],
        ['2', 'two|twice|second|double|both|pair'],
        ['3', 'three|third|triple|thrice'],
        ['4', 'four|fourth|quarter'],
        ['5', 'five|fifth'],
        ['6', 'six|sixth'],
        ['7', 'seven|seventh'],
        ['8', 'eight|eighth'],
        ['9', 'nine|ninth'],
        ['10', 'ten|tenth'],
        ['11', 'eleven|eleventh'],
        ['12', 'twelve|twelfth|dozen'],
        ['13', 'thirteen'],
        ['14', 'fourteen'],
        ['15', 'fifteen'],
        ['16', 'sixteen'],
        ['17', 'seventeen'],
        ['18', 'eighteen'],
        ['19', 'nineteen'],
        ['20', 'twenty|twenties'],
        ['30', 'thirty|thirties'],
        ['40', 'forty|forties'],
        ['50', 'fifty|fifties|half'],
        ['60', 'sixty|sixties'],
        ['70', 'seventy|seventies'],
        ['80', 'eighty|eighties'],
        ['90', 'ninety|nineties'],
        ['100', 'hundred|hundreds'],
        ['1000', 'thousand|thousands']
    ],
    fr: [
        ['0', 'zéro|aucune?'],
        ['1', 'une?|premi(?:er|ère)s?|unique|seule?'],
        ['2', 'deux|deuxièmes?|seconde?s?|double|paire'],
        ['3', 'trois|troisièmes?|triple'],
        ['4', 'quatre|quatrièmes?|quart'],
        ['5', 'cinq|cinquièmes?'],
        ['6', 'six|sixièmes?'],
        ['7', 'sept|septièmes?'],
        ['8', 'huit|huitièmes?'],
        ['9', 'neuf|neuvièmes?'],
        ['10', 'dix|dixièmes?|dizaine'],
        ['11', 'onze|onzièmes?'],
        ['12', 'douze|douzièmes?|douzaine'],
        ['13', 'treize'],
        ['14', 'quatorze'],
        ['15', 'quinze|quinzaine'],
        ['16', 'seize'],
        ['17', 'dix-sept'],
        ['18', 'dix-huit'],
        ['19', 'dix-neuf'],
        ['20', 'vingt|vingtaine'],
        ['30', 'trente|trentaine'],
        ['40', 'quarante|quarantaine'],
        ['50', 'cinquante|cinquantaine|moitié'],
        ['60', 'soixante|soixantaine'],
        ['70', 'soixante-dix'],
        ['80', 'quatre-vingts?'],
        ['90', 'quatre-vingt-dix'],
        ['100', 'cents?|centaines?'],
        ['1000', 'mille|milliers?']
    ]
}

/** True when the text says this number with a word. */
function hasWordFor(value: string, text: string, language: Language): boolean {
    const words = WORDS[language].find(([number]) => number === value)?.[1]
    return (
        words !== undefined &&
        new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})(?![\\p{L}\\p{N}])`, 'iu').test(text)
    )
}

const MONTHS: Readonly<Record<Language, readonly string[]>> = {
    en: 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' '),
    fr: 'janv févr mars avr mai juin juil août sept oct nov déc'.split(' ')
}

/** How often a text has the name of each month (1 to 12). */
function monthsOf(text: string, language: Language): number[] {
    return MONTHS[language].map((name) => {
        const full = language === 'en' ? `${name}(?:\\.|[a-z]*)` : `${name}(?:\\.|[a-zé]*)`
        // `may`, `mars` and `mai` are words too: a month stands next to a number.
        const next = `(?:\\d(?:er|st|nd|rd|th)?,?\\s+(?:of\\s+)?${full}|(?<!\\p{L})${full},?\\s+\\d)`
        return (text.match(new RegExp(next, 'giu')) ?? []).length
    })
}

const ROMAN = /(?<![\p{L}\p{N}])([IVXLC]+)(?:e|er|ère|ème|th)?(?![\p{L}\p{N}])/gu
const ROMAN_VALUES: Readonly<Record<string, number>> = { I: 1, V: 5, X: 10, L: 50, C: 100 }

/** The values of the Roman numbers of a text (`XIXe siècle`). */
function romansOf(text: string): string[] {
    return [...text.matchAll(ROMAN)].map(([, letters = '']) => {
        let sum = 0
        for (let index = 0; index < letters.length; index += 1) {
            const value = ROMAN_VALUES[letters[index] ?? ''] ?? 0
            const next = ROMAN_VALUES[letters[index + 1] ?? ''] ?? 0
            sum += value < next ? -value : value
        }
        return String(sum)
    })
}

/** One thing that is wrong with the numbers of a block. */
export interface NumberFinding {
    readonly level: Level
    readonly message: string
}

/** The signs that go with a number: each with the words that say the same. */
const SIGNS: readonly { sign: string; find: RegExp; words: RegExp }[] = [
    { sign: '%', find: /%/u, words: /per\s?cent|pour\s?cent|percentage|pourcentage/iu },
    { sign: '$', find: /\$|\bUSD\b/u, words: /dollar|bucks?/iu },
    { sign: '€', find: /€|\bEUR\b/u, words: /euro/iu },
    { sign: '£', find: /£|\bGBP\b/u, words: /pound|livre/iu },
    { sign: '¥', find: /¥|\bJPY\b/u, words: /yen|yuan/iu },
    { sign: '°', find: /°/u, words: /degree|degré/iu }
]

/** The signs that no language changes: each one counts as it is. */
const SMALL = /[²³¹⁰-⁹₀-₉¼-¾⅐-⅞∞±≥≤≠≈]/gu

/** The numbers that can stay out of the text of a link: the ones of a target with no text of its own. */
export interface NumberText {
    readonly text: string
    /** The targets that a reader sees because the link has no text. */
    readonly targets: string
}

function same(one: NumberToken, two: NumberToken): boolean {
    return one.values.some((value) => two.values.includes(value))
}

function scaled(token: NumberToken): number[] {
    return token.values
        .filter((value) => /^\d+(?:\.\d+)?$/u.test(value))
        .map((value) => Number((Number(value) * (token.scale ?? 1)).toPrecision(12)))
}

/** Takes each pair that the test accepts out of the two lists, and gives the pairs. */
function takePairs(
    left: NumberToken[],
    right: NumberToken[],
    accepts: (one: NumberToken, two: NumberToken) => boolean
): [NumberToken, NumberToken][] {
    const pairs: [NumberToken, NumberToken][] = []
    for (const one of [...left]) {
        const at = right.findIndex((two) => accepts(one, two))
        const two = right[at]
        if (two === undefined) continue
        pairs.push([one, two])
        left.splice(left.indexOf(one), 1)
        right.splice(at, 1)
    }
    return pairs
}

/** Takes a number with a sign in it for the single numbers of the other side: `1,2` and `1, 2`. */
function takeSplit(compounds: NumberToken[], singles: NumberToken[]): void {
    for (const compound of [...compounds]) {
        if (compound.parts.length === 0) continue
        const left = [...singles]
        const taken = compound.parts.map((part) => {
            const at = left.findIndex((one) => one.parts.length === 0 && one.values.includes(part))
            return at === -1 ? undefined : left.splice(at, 1)[0]
        })
        if (taken.includes(undefined)) continue
        compounds.splice(compounds.indexOf(compound), 1)
        singles.splice(0, singles.length, ...left)
    }
}

/** True when the same word with a capital stands before the number on both sides: `GPT 4.5`. */
function isSameName(before: string, after: string): boolean {
    const name = /(\p{Lu}[\p{L}\p{N}]*)[\s-]$/u
    const one = name.exec(before)?.[1]
    return one !== undefined && one === name.exec(after)?.[1]
}

/** What is wrong with the numbers of a block. */
export function compareNumbers(
    source: NumberText,
    result: NumberText,
    from: Language,
    to: Language
): NumberFinding[] {
    const findings: NumberFinding[] = []
    const refuse = (message: string): void => void findings.push({ level: 'refuse', message })
    const doubt = (message: string): void => void findings.push({ level: 'doubt', message })
    const sourceText = withoutIdioms(source.text)
    const resultText = withoutIdioms(result.text)
    if (sourceText === resultText) return []
    const hasNumber = /\d/u
    if (hasNumber.test(sourceText) || hasNumber.test(resultText)) {
        const left = tokensOf(sourceText, from)
        const right = tokensOf(resultText, to)
        takePairs(left, right, (one, two) => one.raw === two.raw && one.scaleRaw === two.scaleRaw)
        const localized = takePairs(
            left,
            right,
            (one, two) => same(one, two) && one.scale === two.scale
        )
        takePairs(left, right, (one, two) =>
            scaled(one).some((value) => scaled(two).includes(value))
        )
        const sizes = takePairs(left, right, same)
        for (const [one, two] of sizes) {
            const values = `${shown(`${one.raw} ${one.scaleRaw}`.trim())} became ${shown(`${two.raw} ${two.scaleRaw}`.trim())}`
            if (one.scale !== undefined && two.scale !== undefined) {
                refuse(`The size word after a number changed: ${values}.`)
            } else {
                doubt(`The size word after a number is on one side only: ${values}.`)
            }
        }
        for (const [one, two] of localized) {
            const before = sourceText.slice(Math.max(0, one.start - 24), one.start)
            if (!/^\d+\.\d+$/u.test(one.raw) || !two.raw.includes(',')) continue
            if (/(?:\bv|\bversion )$/iu.test(before)) {
                refuse(`The version ${shown(one.raw)} became ${shown(two.raw)}.`)
            } else if (isSameName(before, resultText.slice(0, two.start))) {
                doubt(
                    `The number after a name can be a version: ${shown(one.raw)} became ${shown(two.raw)}.`
                )
            }
        }
        takeSplit(left, right)
        takeSplit(right, left)
        // `the 1990s` and `les années 90`.
        takePairs(left, right, (one, two) => {
            const [short, long] = one.raw.length < two.raw.length ? [one, two] : [two, one]
            return (
                /^\d0$/u.test(short.raw) &&
                /^\d{3}0$/u.test(long.raw) &&
                long.raw.endsWith(short.raw) &&
                /\d['’]?s\b/u.test(from === 'en' ? sourceText : resultText) &&
                /années/iu.test(from === 'en' ? resultText : sourceText)
            )
        })
        // `the 19th century` and `le XIXe siècle`.
        for (const [list, other, text] of [
            [left, romansOf(resultText), sourceText],
            [right, romansOf(sourceText), resultText]
        ] as const) {
            for (const token of [...list]) {
                const ordinal = /^\s*(?:st|nd|rd|th|e|er|ère|ème|siècle|century)/iu
                const at = other.indexOf(token.values[0] ?? '')
                if (at === -1 || !ordinal.test(text.slice(token.end))) continue
                other.splice(at, 1)
                list.splice(list.indexOf(token), 1)
            }
        }
        // `2024-01-02` and `2 janvier 2024`.
        const sourceMonths = monthsOf(sourceText, from)
        const resultMonths = monthsOf(resultText, to)
        for (const [list, own, other] of [
            [left, sourceMonths, resultMonths],
            [right, resultMonths, sourceMonths]
        ] as const) {
            for (const token of [...list]) {
                const month = Number(token.values[0]) - 1
                const free = (other[month] ?? 0) - (own[month] ?? 0)
                if (free <= 0) continue
                other[month] = (other[month] ?? 0) - 1
                list.splice(list.indexOf(token), 1)
            }
        }
        // The text that a link gets can keep a number of its target.
        const ofTargets = tokensOf(source.targets, from)
        for (const token of [...right]) {
            const at = ofTargets.findIndex((target) => same(target, token))
            if (at === -1) continue
            ofTargets.splice(at, 1)
            right.splice(right.indexOf(token), 1)
        }
        // A number in words on the other side.
        for (const token of [...left]) {
            if (!hasWordFor(token.values[0] ?? '', resultText, to)) continue
            doubt(`The number ${shown(token.raw)} of the source is a word in the result.`)
            left.splice(left.indexOf(token), 1)
        }
        for (const token of [...right]) {
            if (!hasWordFor(token.values[0] ?? '', sourceText, from)) continue
            doubt(`The number ${shown(token.raw)} of the result is a word in the source.`)
            right.splice(right.indexOf(token), 1)
        }
        if (left.length > 0 || right.length > 0) {
            const list = (tokens: NumberToken[]): string =>
                tokens.length === 0 ? 'nothing' : tokens.map(({ raw }) => shown(raw)).join(', ')
            refuse(
                `The numbers differ: the source has ${list(left)}, the result has ${list(right)}.`
            )
        }
        const afternoon = /\d\s*p\.?m\b/iu
        if (afternoon.test(sourceText) && !/\d\s*p\.?m\b|après-midi|soir/iu.test(resultText)) {
            doubt('A time with PM has no PM in the result.')
        }
        const negatives = (text: string): number =>
            (text.match(/(?<![^\s(])[-−–](?=\d)/gu) ?? []).length
        if (negatives(sourceText) !== negatives(resultText)) {
            doubt(
                `The source has ${String(negatives(sourceText))} negative number(s), the result has ${String(negatives(resultText))}.`
            )
        }
    }
    for (const { sign, find, words } of SIGNS) {
        const inSource = find.test(sourceText)
        const inResult = find.test(resultText)
        if (inSource && !inResult && !words.test(resultText)) {
            refuse(`The sign ${shown(sign)} of the source is not in the result.`)
        } else if (inResult && !inSource && !words.test(sourceText)) {
            refuse(`The sign ${shown(sign)} of the result is not in the source.`)
        }
    }
    const small = difference(sourceText.match(SMALL) ?? [], resultText.match(SMALL) ?? [])
    if (small.missing.length > 0 || small.added.length > 0) {
        refuse(
            `The small numbers and signs differ: the source has ${shown(small.missing.join(' '))}, the result has ${shown(small.added.join(' '))}.`
        )
    }
    return findings
}
