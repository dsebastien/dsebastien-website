import { smallLetters } from './small-letters.ts'

// The languages of the site (decision R220, issue 311). `/fr/` and `/en/` hold
// the translations of the notes, so no note, folder or alias takes one of
// these names as the first part of an address. The Rust twin is
// `LANGUAGE_NAMES` of `cli/src/names.rs`. Change both in the same commit.

/** The names of the languages of the site, in small letters. */
const LANGUAGE_NAMES: readonly string[] = ['en', 'fr']

/** True when a text is the name of a language of the site, in any letter case: `fr` or `en`, and no longer text. */
export function isLanguageName(text: string): boolean {
    return LANGUAGE_NAMES.includes(smallLetters(text))
}
