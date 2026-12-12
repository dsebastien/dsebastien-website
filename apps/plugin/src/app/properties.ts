import { parseDocument } from 'yaml'
import type { ScalarTag } from 'yaml'

// The properties of a note as the build of the site reads them (issue 224):
// the same reader, with the same options as `apps/site/src/note-properties.ts`,
// so a note that the build would refuse cannot be ticked. A key written two
// times is refused, as the build refuses it. Outside the parity rule: the
// command line program does not read the properties of a note as YAML.

/** The tag `!!timestamp` read as text, as the build reads it. */
const TIMESTAMP_AS_TEXT: ScalarTag = {
    tag: 'tag:yaml.org,2002:timestamp',
    resolve: (text) => text
}

/**
 * The block of properties at the start of a note: a line `---`, the
 * properties, a line `---`. Blank lines can come before it, as the build
 * reads it (`extractFrontmatter` of Astro, issue 224); the first group holds
 * them.
 */
const BLOCK = /^(\uFEFF?(?:[^\S\n]*\n)*)---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/u

/**
 * One plain line when the build of the site cannot read the properties of
 * the note (rule 23): what to fix and on which line of the note. `undefined`
 * when it can, and for a note with no properties. The technical text goes to
 * the console of the caller.
 *
 * @param text the text of the note in the vault
 */
export function propertiesProblem(text: string): string | undefined {
    const block = BLOCK.exec(text)
    if (block === null) {
        return undefined
    }
    const yaml = block[2] ?? ''
    // The lines before the block move every line of the properties.
    const before = (block[1] ?? '').split('\n').length - 1
    const document = parseDocument(yaml, {
        merge: true,
        schema: 'core',
        customTags: [TIMESTAMP_AS_TEXT],
        prettyErrors: true
    })
    const [error] = document.errors
    if (error === undefined) {
        return undefined
    }
    // The line `---` opens the properties, after the blank lines before it.
    const line = (error.linePos?.[0].line ?? 1) + 1 + before
    if (error.code === 'DUPLICATE_KEY') {
        const key = /^\s*([^:\n]+?)\s*:/u.exec(yaml.slice(error.pos[0]))?.[1]
        if (key !== undefined) {
            return `The properties cannot be read: line ${String(line)} has a second \`${key}\`.`
        }
    }
    return `The properties cannot be read: line ${String(line)} is not valid. Correct it in the note.`
}

/**
 * True when the properties of a note, as Obsidian reads them, exclude it
 * (issue 225): the key `publish_ignore` in any letter case, with any value
 * but `false`, as the guard reads it.
 */
export function excludedByProperties(
    properties: Readonly<Record<string, unknown>> | undefined
): boolean {
    return Object.entries(properties ?? {}).some(
        ([key, value]) =>
            key.toLowerCase() === 'publish_ignore' && value !== false && value !== 'false'
    )
}
