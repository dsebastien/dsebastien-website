import type { Configuration } from './configuration.ts'
import { namesInProperties } from './frontmatter.ts'

// The two guards (ADR 0011): a note under a guard is never published,
// whatever is selected. The Rust twin is `cli/src/guards.rs`.

/** The property that says that the tool must never publish a note. */
export const IGNORE_PROPERTY = 'publish_ignore'

export type Guard = 'deny-list' | 'ignore-property'

/** The guard that excludes the path alone: a folder of the deny list covers every file below it. */
export function guardOfPath(path: string, configuration: Configuration): Guard | undefined {
    return configuration.denyList.some((folder) => path.startsWith(`${folder}/`))
        ? 'deny-list'
        : undefined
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
