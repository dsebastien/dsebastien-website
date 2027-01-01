import type { Language } from './check-tree.ts'

// The language of a piece of prose, English or French, from its small words
// and its letters. It is no dictionary: it counts the words that a sentence
// of one language cannot do without ("the", "is", "les", "est"). A text with
// few of them (a name, a title, a list of words) has no known language, and
// nobody is blamed for it.

/** The words that only one of the two languages has. */
const CLEAR: Readonly<Record<Language, string>> = {
    en: `the and of to is are was were be been being with that this these those for from by at it
        its you your yours we our ours they their theirs them he she his her hers him have has had
        having not can could will would should must might which what when where who whom whose why
        how then than there here into about over under between through because while although also
        only just more most any all each every another such own my mine i does did doing done
        make makes made using used get gets got need needs want wants let lets out up down very
        much many few both either neither nor so if in no yes never always often sometimes
        still yet even too again once without within during before after until since against
        people things something anything everything nothing someone everyone anyone know think
        take takes give gives find keep keeps see look looks like work works good better best
        new first last next now today way ways time day year years world life don doesn isn aren
        won didn wasn weren couldn wouldn shouldn cannot`,
    fr: `le la les un une des du de et est sont était étaient être été au aux dans sur pour par avec
        sans sous ce cet cette ces ça cela ceci qui que quoi dont où quand comment pourquoi alors
        ne pas moins très trop aussi mais donc ni je tu il elle nous vous ils elles ses mes tes
        notre nos votre vos leur leurs tout tous toute toutes même mêmes chaque autre autres comme
        entre vers chez depuis pendant avant après faire fait fais font peut peux peuvent doit dois
        doivent ont avons avez suis sommes êtes sera seront soit avait avoir quelque quelques
        plusieurs chose choses rien jamais toujours souvent encore déjà ici là voici voilà puis
        ensuite enfin beaucoup peu bien mieux meilleur meilleure faut veux veut va vont vas aller
        ou en y se sa si celui celle ceux celles lequel laquelle lorsque parce afin ainsi
        juste seulement surtout plutôt presque autant tant tel telle quel quelle quels quelles
        aucun aucune utilise utiliser crée créer ouvre clique choisis ajoute lis écris garde deux`
}

/** The words of one language that the other one, a name or a sign can also be: they count for half. */
const WEAK: Readonly<Record<Language, string>> = {
    en: `a an as on or but do me us one some other same use two may go`,
    fr: `à a as on ou or son ton mon ma ta me te plus car ai es non oui nouvelle nouveau`
}

/** A letter that French has and English has not. */
const FRENCH_LETTER = /[àâçéèêëîïôœùûÿ]/u

/** The short words that French joins to the next one. */
const ELISION =
    /^(?:l|d|j|m|t|s|c|n|qu|lorsqu|puisqu|jusqu|quoiqu|quelqu|presqu|aujourd)['’](?=\p{L})/u

/** The short words that English joins to the one before. */
const CONTRACTION = /(?:n['’]t|['’](?:s|re|ve|ll|d|m))$/u

/** The endings of a word that lean to one language, for a sentence with few small words. */
const ENDING: Readonly<Record<Language, RegExp>> = {
    en: /(?:[a-z]{3}ing|[a-z]{3}ed|[a-z]{3}ly|ness|ful|less|ship|ght|[a-z]{2}ck|th)$/u,
    fr: /(?:[a-z]{2}eur|euse|eux|ique|iques|elle|elles|[a-zé]{3}ée?s?|[a-z]{3}ez|[a-z]{3}oir|aux|[a-z]{3}ent|[a-z]{3}ait)$/u
}

function setOf(words: string): ReadonlySet<string> {
    return new Set(words.split(/\s+/u).filter((word) => word !== ''))
}

const CLEAR_WORDS = { en: setOf(CLEAR.en), fr: setOf(CLEAR.fr) }
const WEAK_WORDS = { en: setOf(WEAK.en), fr: setOf(WEAK.fr) }

/** How much of each language is in a text. */
export interface Measure {
    readonly en: number
    readonly fr: number
    /** The number of words. */
    readonly words: number
    /** The long words that start with a capital, and all the long words, but for the first word of the text. */
    readonly capitals: number
    readonly longWords: number
}

const WORD = /\p{L}+(?:['’]\p{L}+)*/gu

export function wordsOf(text: string): string[] {
    return text.match(WORD) ?? []
}

export function measure(text: string): Measure {
    const words = wordsOf(text)
    let en = 0
    let fr = 0
    let capitals = 0
    let longWords = 0
    words.forEach((written, index) => {
        if (index > 0 && written.length >= 4) {
            longWords += 1
            if (/^\p{Lu}/u.test(written)) capitals += 1
        }
        let word = written.toLowerCase()
        if (ELISION.test(word)) {
            fr += 1
            word = word.replace(ELISION, '')
        } else if (CONTRACTION.test(word)) {
            en += 1
            word = word.replace(CONTRACTION, '')
        }
        const inEnglish = CLEAR_WORDS.en.has(word)
        const inFrench = CLEAR_WORDS.fr.has(word)
        // A word that both languages have says little.
        const weak = WEAK_WORDS.en.has(word) && WEAK_WORDS.fr.has(word) ? 0.25 : 0.5
        if (inEnglish) en += 1
        else if (WEAK_WORDS.en.has(word)) en += weak
        if (inFrench) fr += 1
        else if (WEAK_WORDS.fr.has(word)) fr += weak
        if (!inEnglish && !inFrench) {
            if (FRENCH_LETTER.test(word)) fr += 0.5
            else if (word.length >= 5 && ENDING.en.test(word)) en += 0.25
            else if (word.length >= 5 && ENDING.fr.test(word)) fr += 0.25
        }
    })
    return { en, fr, words: words.length, capitals, longWords }
}

/** True when most long words start with a capital: a title or a list of names, not a sentence. */
export function isTitle(measured: Measure): boolean {
    return measured.capitals >= 1 && measured.capitals >= 0.7 * measured.longWords
}

/** The language of a text, when its small words say it clearly. */
export function languageOf(text: string): Language | undefined {
    const { en, fr, words } = measure(text)
    const [language, most, least]: [Language, number, number] =
        en >= fr ? ['en', en, fr] : ['fr', fr, en]
    return most >= 1.5 && most >= 2.5 * least && most >= 0.15 * words ? language : undefined
}

/**
 * True for a text that holds a sentence of the language: enough words, enough
 * of its small words, and few of the other language.
 */
export function isSentenceOf(text: string, language: Language): boolean {
    const measured = measure(text)
    const own = measured[language]
    const other = measured[language === 'en' ? 'fr' : 'en']
    return measured.words >= 5 && own >= 2 && own >= 2.5 * other && own >= 0.2 * measured.words
}

/** The letters that words of one language often have and words of the other one rarely. */
const SHAPE: Readonly<Record<Language, RegExp>> = {
    en: /w|k|th|sh|gh|oo|ee|[a-z]{2}y$|[a-z]{3}(?:ing|ed|ly|ness|ful|less|ers|ors|er|or)$|[^aeiou]{2}s$/u,
    fr: /[àâçéèêëîïôœùû]|qu|[a-z]{2}(?:eux|euse|eur|eurs|aux|ique|iques|oir|oire|ez|elle|elles|ir|er|re|res|ent)$/u
}

/**
 * How much a text that did not change looks like a text that was forgotten: a
 * translation of several common words is never the same text. `sure`: its
 * words have the letters of the language. `perhaps`: too few words to tell.
 */
export function looksForgotten(
    text: string,
    from: Language,
    to: Language
): 'sure' | 'perhaps' | undefined {
    const measured = measure(text)
    if (measured[to] > measured[from] || isTitle(measured)) return undefined
    const common = wordsOf(text).filter((word) => /^\p{Ll}{4,}$/u.test(word))
    const shaped = (language: Language): number =>
        common.filter((word) => SHAPE[language].test(word) || CLEAR_WORDS[language].has(word))
            .length
    // A list of English words in a French note was English before.
    if (shaped(from) <= shaped(to)) return undefined
    // French with no small word and no accent is rare: the letters alone do not prove it.
    const words = from === 'en' || measured.fr >= 1
    if (common.length >= 6 && shaped(from) >= 2 && measured[to] === 0 && words) return 'sure'
    return common.length >= 4 ? 'perhaps' : undefined
}

/** The sentences of a text. */
export function sentencesOf(text: string): string[] {
    return text
        .split(/(?<=[.!?…]["”»)\]]*)\s+|\n+|(?<=\s[:;])\s+|(?<=:)\s+/u)
        .map((sentence) => sentence.trim())
        .filter((sentence) => sentence !== '')
}
