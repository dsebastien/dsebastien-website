import { smallLetters } from '@dsebastien-website/resolver'
import { compareEachCodePoint as compareCodePoints } from '../../plugin/src/publishing/order.ts'
import {
    cutDescription,
    NO_SPACES,
    plainTextOf,
    wholeDescription,
    type DescriptionInput
} from './descriptions.ts'

// The lead of a note page: what the page says of a note between its title and
// its text (issue 299, R213). "Part of" names the maps of content that hold
// the note (PAGE-09), and "In short" shows its description (PAGE-08), unless
// the text of the note already says it.

/** How many maps of content "Part of" names, at most. */
export const PART_OF_ON_PAGE = 3

/** The longest text of "In short", in characters, the end mark included. */
export const IN_SHORT_LENGTH = 300

/** The longest description of a card of a list and of a result of the search, in characters (issue 300). */
export const LISTED_DESCRIPTION_LENGTH = 120

/** A published map of content, as "Part of" reads it. */
export interface MapOfContent {
    readonly vaultPath: string
    /** Its display title. */
    readonly title: string
    /** The vault paths of the published notes that its text links to. */
    readonly links: readonly string[]
}

/**
 * "Part of": the vault paths of the maps of content that hold a note, for each
 * note. The map with the title of the note comes first, in any letter case,
 * then the smallest maps (the fewest notes that their text links to), as they
 * are the most specific; {@link PART_OF_ON_PAGE} at most. Ties go by the vault
 * paths in the order of their code points, so two builds give the same list. A
 * map is never a part of itself. The maps are read one time.
 */
export function partOfFrom(
    maps: Iterable<MapOfContent>
): (note: { readonly vaultPath: string; readonly title: string }) => readonly string[] {
    const read = Array.from(maps, ({ vaultPath, title, links }) => {
        const held = new Set(links)
        held.delete(vaultPath)
        return { vaultPath, title: smallLetters(title), held }
    }).sort(
        (one, two) =>
            one.held.size - two.held.size || compareCodePoints(one.vaultPath, two.vaultPath)
    )
    // The maps of each note, the smallest first.
    const holding = new Map<string, (typeof read)[number][]>()
    for (const map of read) {
        for (const note of map.held) {
            const known = holding.get(note)
            if (known === undefined) holding.set(note, [map])
            else known.push(map)
        }
    }
    return ({ vaultPath, title }) => {
        const found = holding.get(vaultPath) ?? []
        const own = smallLetters(title)
        return [
            ...found.filter((map) => map.title === own),
            ...found.filter((map) => map.title !== own)
        ]
            .slice(0, PART_OF_ON_PAGE)
            .map((map) => map.vaultPath)
    }
}

/** How many words are the start of a text, for {@link inShortOf}. */
const START_WORDS = 110

/** The share of the longer words of a description that the start of a text repeats. */
const REPEATED = 3 / 4

/** The letters of a longer word: 4, or 2 in a script written without spaces, whose words are short. */
const LONGER_WORD = 4
const LONGER_WORD_NO_SPACES = 2

/** The words of a text: Chinese and Japanese words too, by a dictionary. */
const WORDS = new Intl.Segmenter('en', { granularity: 'word' })

/** Every letter of a script written without spaces. */
const EACH_NO_SPACES = new RegExp(NO_SPACES.source, 'gu')

/** The words of a text in small letters, `limit` at most, with no mark inside a word. */
function wordsOf(text: string, limit = Number.POSITIVE_INFINITY): Set<string> {
    const words = new Set<string>()
    let count = 0
    for (const { segment, isWordLike } of WORDS.segment(smallLetters(text.normalize('NFC')))) {
        if (isWordLike !== true) continue
        if (count === limit) break
        count += 1
        words.add(segment.replace(/[^\p{L}\p{N}\p{M}]/gu, ''))
    }
    return words
}

function isLonger(word: string): boolean {
    const letters = word.match(/\p{L}/gu)?.length ?? 0
    return letters >= (NO_SPACES.test(word) ? LONGER_WORD_NO_SPACES : LONGER_WORD)
}

/**
 * A text for a comparison word for word: its letters and its numbers in small
 * letters, with one space around each word. A letter of a script written
 * without spaces is a word of its own: a dictionary can cut the same words in
 * two ways in two sentences.
 */
function plainWords(text: string): string {
    const words = smallLetters(text.normalize('NFC'))
        .replace(/['‘’ʼ]/gu, '')
        .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
        .replace(EACH_NO_SPACES, ' $& ')
        .replace(/ +/gu, ' ')
        .trim()
    return ` ${words} `
}

/** True for a text that says nothing next to a title: marks only, or the words of the title. */
function saysNothingNew(text: string, title: string): boolean {
    const words = plainWords(text)
    return words.trim() === '' || words === plainWords(title)
}

/**
 * The description of a note on a card of a list and in the title results of
 * the search (issue 300, R215): the one that the note writes, cut at a word end
 * to {@link LISTED_DESCRIPTION_LENGTH} characters. `undefined` when the note
 * writes none, or only the words of its title.
 */
export function listedDescriptionOf(
    properties: DescriptionInput['properties'],
    title: string
): string | undefined {
    const whole = wholeDescription(properties)
    return whole === undefined || saysNothingNew(whole, title)
        ? undefined
        : cutDescription(whole, LISTED_DESCRIPTION_LENGTH)
}

/**
 * "In short": the description of a note as a reader sees it, cut at a word end
 * to {@link IN_SHORT_LENGTH} characters. `undefined` when the note writes none,
 * when it has the words of the title only, and when the text of the note
 * already says it: word for word, with the letter case, the
 * punctuation and the markup ignored, or with three quarters or more of the
 * different longer words of the description in the start of the text, without
 * its headings. A description with no longer word is compared word for word only.
 *
 * @param html the body of the note page
 * @param title the title that the page shows
 */
export function inShortOf(
    properties: DescriptionInput['properties'],
    html: string,
    title: string
): string | undefined {
    const whole = wholeDescription(properties)
    if (whole === undefined) return undefined
    const shown = cutDescription(whole, IN_SHORT_LENGTH)
    if (saysNothingNew(shown, title)) return undefined
    const words = plainWords(shown)
    const text = plainTextOf(html)
    if (plainWords(text).includes(words)) return undefined
    const longer = [...wordsOf(shown)].filter(isLonger)
    if (longer.length === 0) return shown
    const start = wordsOf(text, START_WORDS)
    const repeated = longer.filter((word) => start.has(word)).length
    return repeated / longer.length >= REPEATED ? undefined : shown
}
