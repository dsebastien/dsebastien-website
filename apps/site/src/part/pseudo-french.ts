// Pseudo-French text (prototype of issue 309): a stand-in for a translation,
// with no service and no model. The same text always gives the same result, and
// each word gives the same words everywhere, so a link to a heading still finds
// its heading. The text gets about a quarter longer, as French does, and the
// structure stays: properties, code, math, addresses, link targets, tags, ids,
// embeds, HTML tags and comments.

/** The most frequent English words, with words that a French text uses often. */
const WORDS: Readonly<Record<string, string>> = {
    a: 'une',
    about: 'sur',
    after: 'après',
    all: 'tous',
    also: 'aussi',
    an: 'une',
    and: 'et',
    any: 'toute',
    are: 'sont',
    as: 'comme',
    at: 'vers',
    be: 'être',
    because: 'car',
    been: 'été',
    before: 'avant',
    being: 'étant',
    best: 'meilleur',
    between: 'entre',
    both: 'deux',
    but: 'mais',
    by: 'par',
    can: 'peut',
    could: 'pourrait',
    create: 'créer',
    day: 'journée',
    different: 'différent',
    do: 'faire',
    does: 'fait',
    each: 'chaque',
    even: 'même',
    every: 'chaque',
    example: 'exemple',
    first: 'premier',
    for: 'pour',
    from: 'depuis',
    get: 'obtenir',
    go: 'aller',
    good: 'bonne',
    has: 'possède',
    have: 'avoir',
    help: 'aider',
    how: 'comment',
    if: 'si',
    important: 'important',
    in: 'dans',
    into: 'vers',
    is: 'est',
    it: 'cela',
    its: 'son',
    just: 'simplement',
    know: 'savoir',
    knowledge: 'savoir',
    less: 'moins',
    life: 'existence',
    like: 'comme',
    make: 'faire',
    many: 'plusieurs',
    may: 'peut',
    might: 'pourrait',
    more: 'plus',
    most: 'plupart',
    much: 'beaucoup',
    must: 'doit',
    need: 'besoin',
    new: 'nouveau',
    no: 'aucun',
    not: 'pas',
    note: 'note',
    notes: 'notes',
    of: 'de la',
    on: 'sur',
    one: 'un',
    only: 'seulement',
    or: 'ou',
    other: 'autre',
    our: 'notre',
    out: 'dehors',
    over: 'au-dessus',
    own: 'propre',
    people: 'gens',
    quote: 'citation',
    related: 'liées',
    see: 'voir',
    should: 'devrait',
    so: 'ainsi',
    some: 'quelques',
    such: 'telle',
    system: 'système',
    take: 'prendre',
    than: 'que',
    that: 'que',
    the: 'les',
    their: 'leurs',
    them: 'eux',
    then: 'ensuite',
    there: 'là',
    these: 'ces',
    they: 'elles',
    thing: 'chose',
    things: 'choses',
    this: 'cette',
    those: 'ces',
    through: 'par',
    time: 'temps',
    to: 'pour',
    too: 'aussi',
    up: 'haut',
    us: 'nous',
    use: 'utiliser',
    used: 'utilisée',
    using: 'avec',
    very: 'vraiment',
    want: 'souhaiter',
    was: 'était',
    way: 'manière',
    we: 'nous',
    well: 'bien',
    were: 'étaient',
    what: 'ce que',
    when: 'quand',
    where: 'où',
    which: 'laquelle',
    while: 'pendant',
    who: 'qui',
    why: 'pourquoi',
    will: 'sera',
    with: 'avec',
    without: 'sans',
    work: 'travail',
    world: 'monde',
    would: 'serait',
    year: 'année',
    years: 'années',
    you: 'vous',
    your: 'votre'
}

/** What a word that the table lacks gets at its end. */
const ENDS = ['e', 'é', 'es', 'er', 'ée', 'ant', 'ique', 'eur', 'ment', 'aire', 'al', 'if'] as const

/** FNV-1a of a text. */
function hashOf(text: string): number {
    let hash = 0x811c9dc5
    for (let at = 0; at < text.length; at += 1) {
        hash = Math.imul(hash ^ text.charCodeAt(at), 0x01000193) >>> 0
    }
    return hash
}

const known = new Map<string, string>()

/** The words that take the place of a word. A word in capitals, such as an acronym, stays. */
function wordOf(word: string, salt: string): string {
    const key = `${salt}\u0000${word}`
    const before = known.get(key)
    if (before !== undefined) return before
    const small = word.toLowerCase()
    let next = word
    if (word.length === 1 || word !== word.toUpperCase()) {
        const row = Object.hasOwn(WORDS, small) ? WORDS[small] : undefined
        // Another salt never gives a word the same end.
        const shift = salt === '' ? 0 : 1 + (hashOf(salt) % (ENDS.length - 1))
        const end = ENDS[(hashOf(small) + shift) % ENDS.length] ?? 'e'
        next = row ?? (word.length < 3 ? word : `${small}${end}`)
        const first = word.charAt(0)
        if (first !== first.toLowerCase()) next = `${next.charAt(0).toUpperCase()}${next.slice(1)}`
    }
    known.set(key, next)
    return next
}

/** A word of a Latin text. */
const WORD = /(?<![\p{L}\p{N}_])[A-Za-z][a-zA-Z]*(?![\p{L}\p{N}_])/gu

/** A plain text in pseudo-French: each of its words, and nothing else of it. */
export function pseudoFrenchText(text: string, salt = ''): string {
    return text.replace(WORD, (word) => wordOf(word, salt))
}

/** What stays as it is inside a line. The groups of a wikilink give the parts that a reader sees. */
const KEPT = new RegExp(
    [
        String.raw`(?<ticks>\x60+)[^\x60].*?\k<ticks>`,
        String.raw`%%.*?%%`,
        String.raw`!?\[\[(?<target>[^\]\[|#]*)(?<heading>#[^\]\[|]*)?(?<label>\|[^\]\[]*)?\]\]`,
        String.raw`\]\((?:[^()\n]|\([^()\n]*\))*\)`,
        String.raw`<[^<>\n]+>`,
        String.raw`(?:https?|obsidian|mailto|file):[^\s)>\]]+`,
        String.raw`\b[\w.+-]+@[\w-]+\.[\w.]+`,
        String.raw`\b(?:www\.)?[\w-]+(?:\.[\w-]+)+(?:\/[^\s)>\]]*)?`,
        String.raw`\$\$.*?\$\$`,
        String.raw`\$(?=\S)[^$\n]*\S\$|\$\S\$`,
        String.raw`(?<=^|[\s(])#[\p{L}\p{N}_/-]+`,
        String.raw`(?<=^|\s)\^[A-Za-z0-9-]+\s*$`,
        String.raw`\[\^[^\]\s]+\]`,
        String.raw`\[![^\]\s]+\]`,
        String.raw`\{\{.*?\}\}`,
        String.raw`&#?\w+;`,
        String.raw`^[ \t]*\[[^\]]+\]:.*$`
    ].join('|'),
    'gu'
)

/** One line of the text of a note. */
function lineOf(line: string, salt: string): string {
    let next = ''
    let end = 0
    for (const match of line.matchAll(KEPT)) {
        next += pseudoFrenchText(line.slice(end, match.index), salt)
        const { target, heading, label } = match.groups ?? {}
        const text = match[0]
        if (target === undefined) {
            next += text
        } else {
            const place =
                heading === undefined || heading.includes('^')
                    ? (heading ?? '')
                    : pseudoFrenchText(heading, salt)
            // The label of an embed can be the size of an image: it has no word.
            const shown = label === undefined ? '' : pseudoFrenchText(label, salt)
            next += `${text.startsWith('!') ? '!' : ''}[[${target}${place}${shown}]]`
        }
        end = match.index + text.length
    }
    return next + pseudoFrenchText(line.slice(end), salt)
}

/** The text of a note without its properties. */
export function pseudoFrenchBody(body: string, salt = ''): string {
    let fence: string | undefined
    let math = false
    let comment = false
    return body
        .split('\n')
        .map((line) => {
            const bare = line.replace(/^(?:\s*>)*\s*(?:[-*+]\s+|\d+[.)]\s+)?/u, '')
            const mark = /^(`{3,}|~{3,})/u.exec(bare)?.[1]
            if (fence !== undefined) {
                if (mark?.startsWith(fence) === true && bare.trim() === mark) fence = undefined
                return line
            }
            if (mark !== undefined) {
                fence = mark
                return line
            }
            const turns = (sign: string): boolean => line.split(sign).length % 2 === 0
            if (math || comment) {
                if (math && turns('$$')) math = false
                else if (comment && turns('%%')) comment = false
                return line
            }
            if (turns('$$')) {
                math = true
                return line
            }
            if (turns('%%')) {
                comment = true
                return line
            }
            return lineOf(line, salt)
        })
        .join('\n')
}

/** The value of a property on one line: not a list, a map or a text of several lines. */
const SCALAR = /^(?<key>title|description|language):(?<space>\s+)(?<value>[^\s>|[{&*!#].*)$/u

/**
 * A cleaned note in pseudo-French: its text, its title and its description,
 * and the property `language`. A note that is in French already stays as it is.
 *
 * @param title the title of a note whose properties have none: its file name
 * @param salt another salt gives another text on every page
 */
export function pseudoFrenchNote(note: string, title: string, salt = ''): string {
    const match = /^---\r?\n(?<properties>(?:.*\r?\n)*?)---(?:\r?\n|$)/u.exec(note)
    const lines = match?.groups?.['properties']?.split(/\r?\n/u).slice(0, -1) ?? []
    const body = match === null ? note : note.slice(match[0].length)
    const valueOf = (key: string): string | undefined =>
        lines
            .map((line) => SCALAR.exec(line)?.groups)
            .find((groups) => groups?.['key'] === key)
            ?.['value']?.replace(/^["']|["']$/gu, '')
    if (/^fr(?:-|$)/iu.test(valueOf('language') ?? '')) return note
    const named = valueOf('title') !== undefined
    const kept = lines
        .filter((line) => !/^language:/u.test(line) && (named || !/^title:\s*$/u.test(line)))
        .map((line) => {
            const { key, space, value } = SCALAR.exec(line)?.groups ?? {}
            return key === undefined || value === undefined
                ? line
                : `${key}:${space ?? ' '}${pseudoFrenchText(value, salt)}`
        })
    return [
        '---',
        ...kept,
        ...(named ? [] : [`title: ${JSON.stringify(pseudoFrenchText(title, salt))}`]),
        'language: fr',
        '---',
        pseudoFrenchBody(body, salt)
    ].join('\n')
}

/** A canvas file in pseudo-French: the text of its cards and the labels of its groups and edges. */
export function pseudoFrenchCanvas(text: string, salt = ''): string {
    const canvas = JSON.parse(text) as Record<string, unknown>
    for (const list of [canvas['nodes'], canvas['edges']]) {
        if (!Array.isArray(list)) continue
        for (const item of list as Record<string, unknown>[]) {
            if (typeof item['text'] === 'string')
                item['text'] = pseudoFrenchBody(item['text'], salt)
            if (typeof item['label'] === 'string') {
                item['label'] = pseudoFrenchText(item['label'], salt)
            }
        }
    }
    return JSON.stringify(canvas, null, text.includes('\n\t') ? '\t' : 2)
}
