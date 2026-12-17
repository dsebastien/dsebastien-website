import type { Configuration } from './configuration.ts'
import { namesInProperties } from './frontmatter.ts'
import { patternOfPath } from './glob.ts'

// The guards (ADR 0011, and the name patterns of R175): a note under a guard is never published,
// whatever is selected. The Rust twin is `cli/src/guards.rs`.

/** The property that says that the tool must never publish a note. */
export const IGNORE_PROPERTY = 'publish_ignore'

export type Guard = 'deny-list' | 'name-pattern' | 'ignore-property'

/**
 * The guard that excludes the path alone: a folder of the deny list covers
 * every file below it, and a name pattern (R175) covers every note and canvas
 * whose name it matches, in any folder.
 */
export function guardOfPath(path: string, configuration: Configuration): Guard | undefined {
    if (configuration.denyList.some((folder) => path.startsWith(`${folder}/`))) {
        return 'deny-list'
    }
    return patternOfPath(path, configuration.namePatterns) === undefined
        ? undefined
        : 'name-pattern'
}

/** The guard that excludes the note, or `undefined` when no guard does. */
export function guardOf(
    path: string,
    text: string,
    configuration: Configuration
): Guard | undefined {
    const guard = guardOfPath(path, configuration)
    if (guard !== undefined) {
        return guard
    }
    // The reading fails closed: every form of the key excludes the note,
    // unless its value is exactly `false`.
    if (namesInProperties(text, IGNORE_PROPERTY)) {
        return 'ignore-property'
    }
    return undefined
}

/**
 * True when the properties of a note, as a reader of YAML gives them (the
 * metadata cache of Obsidian), exclude it (issue 225): a key `publish_ignore`
 * in any case of its ASCII letters, with any value but `false`. It is the
 * reading of `guardOf` on the parsed properties, so a menu and the guard
 * agree. A spelling of false that the reader turns into the boolean (`False`)
 * is read as `false`: the review of the change, which reads the text, has the
 * last word.
 */
export function ignoredByProperties(
    properties: Readonly<Record<string, unknown>> | undefined
): boolean {
    return Object.entries(properties ?? {}).some(
        ([key, value]) =>
            key.replace(/[A-Z]/gu, (letter) => letter.toLowerCase()) === IGNORE_PROPERTY &&
            value !== false &&
            value !== 'false'
    )
}

/**
 * True when the properties hold the key with a value that the metadata cache
 * cannot tell from the guard's `false` (issue 225): the boolean `false` or
 * the text `false`. The guard reads the text of the note: `false` alone does
 * not exclude, but `False`, `FALSE` or `"false"` do, and the reader of YAML
 * gives the same value for all of them. For such a note the answer of the
 * guard comes from the text.
 */
export function hasFalseForm(properties: Readonly<Record<string, unknown>> | undefined): boolean {
    return Object.entries(properties ?? {}).some(
        ([key, value]) =>
            key.replace(/[A-Z]/gu, (letter) => letter.toLowerCase()) === IGNORE_PROPERTY &&
            (value === false || value === 'false')
    )
}
