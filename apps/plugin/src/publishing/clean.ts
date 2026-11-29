import { marksOf, withoutProperty } from './frontmatter.ts'
import { contentHash } from './hash.ts'

// The cleaning step: a selected note becomes one cleaned note (MOD-03 of the
// spec). The Rust twin is `cli/src/clean.rs`.

/** The version of the cleaning step. A new version makes a technical update of every note (PUB-24). */
export const CLEANING_VERSION = 5

/** The property that records in the vault that a note is published. Only the tool writes it. */
export const STATE_PROPERTY = 'public_note'

/**
 * The source of a note: its text in the vault without its byte order marks,
 * with Unix line ends, without the state property and without properties that
 * hold no line. The property is the state in the vault, not content, so a
 * correction of the property never makes a note "changed" (PUB-14), also when
 * the tool had to add the properties to write it.
 */
export function sourceOf(text: string): string {
    return fingerprintTextOf(text, [])
}

/**
 * The text that the fingerprint of a note is the hash of (decision R108):
 * the source, also without the properties of the list
 * `fingerprintIgnoredProperties`, each removed as the state property is but
 * in any case of its ASCII letters. With an empty list, it is the source.
 */
export function fingerprintTextOf(text: string, ignored: readonly string[]): string {
    // The properties are removed from the text as the vault has it, as the
    // guard and the write read it. The line ends are converted after: a first
    // line `---` with two carriage returns must not open properties here.
    const unmarked = text.slice(marksOf(text).length)
    // The state property in its exact case; the properties of the list in
    // any case of their ASCII letters, as Obsidian reads a name.
    const kept = ignored.reduce(
        (rest, key) => withoutProperty(rest, key, true),
        withoutProperty(unmarked, STATE_PROPERTY)
    )
    const source = kept.replaceAll('\r\n', '\n')
    // The text below removed properties can start with a mark too.
    return source.slice(marksOf(source).length)
}

/**
 * The fingerprint of a note (decision R108): `sha256:` and the hash of the
 * text of `fingerprintTextOf`. A text that differs from another one only in
 * these properties has its fingerprint.
 */
export function fingerprintOf(text: string, ignored: readonly string[]): string {
    return contentHash(fingerprintTextOf(text, ignored))
}

/**
 * The cleaned note of a source. It changes nothing: a selected note is
 * published as it is in the vault (ADR 0011). Version 2 resolves the links of
 * the note with no change of its text: the result is the list `links` of the
 * manifest entry (`links.ts`). Version 3 adds the attachments, and version 4
 * the aliases (`aliasesOf`). Later slices remove what is not for rendering.
 */
export function cleanNote(source: string): string {
    return source
}
