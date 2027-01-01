import type { Language } from './source.ts'

// The language of a text, by its small words. `on` and `a` are words of both, so they say nothing. It tells English from French,
// and says nothing when it is not sure: a note can also be in Latin.

const FRENCH = new Set(
    'le la les un une des du de et est sont dans que qui pour pas avec sur ce cette ces nous vous il elle ils elles je tu ne au aux mais ou où se sa son ses leur comme tout être par'.split(
        ' '
    )
)
const ENGLISH = new Set(
    "the and of to is are in that it for you with this be not your an have has was were by from as at or but they we i he she his her its their can will which what when how all don't it's there do".split(
        ' '
    )
)

/** How many small words of each language a text has. */
export function smallWordsOf(text: string): { en: number; fr: number; words: number } {
    let en = 0
    let fr = 0
    let words = 0
    for (const [word] of text
        .toLowerCase()
        .matchAll(
            /\p{L}+['’](?:t|s|re|ve|ll|d|m)(?!\p{L})|(?:qu|[ldcnsjmt])['’](?=\p{L})|\p{L}+/gu
        )) {
        words += 1
        // `l'`, `qu'`: a short word that only French writes before another.
        if (/^(?:qu|[ldcnsjmt])['’]$/u.test(word)) fr += 1
        if (FRENCH.has(word)) fr += 1
        if (ENGLISH.has(word.replace('’', "'"))) en += 1
    }
    return { en, fr, words }
}

/** The language of a text, or `undefined` when its small words do not say it. */
export function languageOfText(text: string, fewest = 2): Language | undefined {
    const { en, fr } = smallWordsOf(text)
    if (fr >= fewest && fr > en * 2) return 'fr'
    if (en >= fewest && en > fr * 2) return 'en'
    return undefined
}
