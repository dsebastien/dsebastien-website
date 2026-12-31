import { isDeepStrictEqual } from 'node:util'
import { extractFrontmatter } from '@astrojs/markdown-remark'
import {
    parseDocument,
    type DocumentOptions,
    type ParseOptions,
    type ScalarTag,
    type SchemaOptions
} from 'yaml'

// The properties of a cleaned note, as the build reads them (issue 48, R59).
//
// The reader of a content collection of Astro turns a date of the properties
// into a moment in UTC. That loses what the vault writes: a time with a time
// zone shows another hour and sometimes another day, a time at midnight loses
// its time, and a day that the calendar does not have becomes another day. So
// the build reads the properties itself, with the same reader and the same
// rules as Astro but for one: a date stays a text. The panel and the title
// band then show a date as the vault writes it (R58, R59).

/** The tag `!!timestamp` of a property, read as the text that the note writes. */
const TIMESTAMP_AS_TEXT: ScalarTag = {
    tag: 'tag:yaml.org,2002:timestamp',
    resolve: (text) => text
}

/**
 * How the site reads the YAML of the properties: the options of the reader of
 * Astro (`parseYaml`), without its tag for dates. The reader still knows the
 * tag `!!timestamp` when a note writes it: that date stays a text too (issue
 * 93). A warning of the parser quotes the note, so it writes none.
 * `private-properties.ts` reads and writes the properties with them too.
 */
export const YAML_OPTIONS = {
    merge: true,
    schema: 'core',
    customTags: [TIMESTAMP_AS_TEXT],
    logLevel: 'error'
} satisfies ParseOptions & DocumentOptions & SchemaOptions

/**
 * The refusal of a note that names a private property which cannot be taken
 * out for sure (issue 6): its page is left out, as the page of a note whose
 * properties cannot be read (`NoteProperties`). Its message quotes nothing of
 * the note. `private-properties.ts` throws it.
 */
export class PrivatePropertiesError extends Error {
    constructor() {
        super('the note names a private property, and its properties cannot be read without it')
        this.name = 'PrivatePropertiesError'
    }
}

/** A note that starts with a block between `+++` lines, as the reader of Astro finds it. */
const TOML_BLOCK = /^\uFEFF?\s*\+\+\+/u

/**
 * The properties of a cleaned note, in the order of the note. A note without
 * properties, or whose properties are no list of keys, has none. It throws
 * for properties that cannot be read, as the reader of Astro does. One case
 * is new: a date is a text, so one date as a key with and without quotes is
 * the same key two times.
 *
 * @param source the text of the cleaned note
 */
export function readProperties(source: string): Readonly<Record<string, unknown>> {
    // Obsidian reads properties between `---` lines only. Astro also finds a
    // TOML block between `+++` lines: for the site that block is no property.
    if (TOML_BLOCK.test(source)) {
        return {}
    }
    const yaml = extractFrontmatter(source)
    if (yaml === undefined) {
        return {}
    }
    const document = parseDocument(yaml, YAML_OPTIONS)
    const [error] = document.errors
    if (error !== undefined) {
        throw error
    }
    const properties: unknown = document.toJS()
    return typeof properties === 'object' && properties !== null && !Array.isArray(properties)
        ? (properties as Readonly<Record<string, unknown>>)
        : {}
}

/**
 * A published note of a site, with the digest of its cleaned note, when the
 * content collection gives one.
 */
export interface NoteOfSite {
    readonly vaultPath: string
    readonly digest?: string | number
}

/** The properties of a note, with the digest that they were read for. */
interface Kept {
    readonly digest: string | number
    readonly properties: Readonly<Record<string, unknown>>
}

/**
 * The properties of the notes of a site, kept between two reads (issue 93).
 * The dev server makes the site at each request: a note whose digest did not
 * change keeps its properties, so a request reads only the notes that
 * changed. A note with no digest is read each time. A build reads one time.
 */
/** A published note whose properties the build cannot read (issue 224): its page is left out. */
export interface BrokenNote {
    readonly vaultPath: string
    /** The reason, for the output of the build. */
    readonly reason: string
    /** The plain line of the deploy report, which the publication center shows. */
    readonly warning: string
}

/** The plain line of a note whose page the build left out (rule 23, issue 224). */
export function brokenNoteWarning(vaultPath: string): string {
    return `The page of "${vaultPath}" is offline: its properties cannot be read. Fix the note, then publish it again.`
}

/** The lines about the broken notes of a build: one for the output of the build and one for the report, per note. */
export function brokenNoteLines(
    broken: readonly BrokenNote[],
    cloud: boolean
): { readonly output: string; readonly report: string }[] {
    if (!cloud) {
        return broken.map(({ vaultPath, reason, warning }) => ({
            output: `"${vaultPath}": ${reason}`,
            report: warning
        }))
    }
    // Others can read the log of a build at Cloudflare: a count, no name (issue 290).
    const line = `The pages of ${String(broken.length)} note(s) are offline: their properties cannot be read. Run the deployment on the machine to see which.`
    return broken.length === 0 ? [] : [{ output: line, report: line }]
}

export class NoteProperties {
    #kept = new Map<string, Kept>()
    #privateProperties: readonly string[] = []
    #broken: BrokenNote[] = []

    /** The notes of the last read whose properties cannot be read, in the order of the notes. */
    get broken(): readonly BrokenNote[] {
        return this.#broken
    }

    /**
     * The properties of these notes, by vault path. A note that is not in the
     * list is forgotten.
     *
     * A note whose properties cannot be read is left out, and `broken`
     * names it: one note never stops the whole build (issue 224). So is a
     * note whose text is refused for a private property (issue 6).
     *
     * @param notes the published notes of the site
     * @param source the public text of the cleaned note of a vault path
     * @param privateProperties the names of the private properties that the
     * source leaves out: with another list, every note is read again (issue 6)
     */
    async read(
        notes: readonly NoteOfSite[],
        source: (vaultPath: string) => Promise<string>,
        privateProperties: readonly string[]
    ): Promise<Map<string, Readonly<Record<string, unknown>>>> {
        const read = new Map<string, Readonly<Record<string, unknown>>>()
        const kept = new Map<string, Kept>()
        const broken: BrokenNote[] = []
        if (!isDeepStrictEqual(privateProperties, this.#privateProperties)) this.#kept = new Map()
        this.#privateProperties = privateProperties
        for (const { vaultPath, digest } of notes) {
            const known = this.#kept.get(vaultPath)
            let properties: Readonly<Record<string, unknown>>
            if (known !== undefined && digest !== undefined && known.digest === digest) {
                properties = known.properties
            } else {
                let text: string | undefined
                try {
                    text = await source(vaultPath)
                    properties = readProperties(text)
                } catch (error) {
                    // A text that cannot be read from the content store stops the build.
                    if (text === undefined && !(error instanceof PrivatePropertiesError)) {
                        throw error
                    }
                    // The page of the note is left out, the rest of the site is built.
                    broken.push({
                        vaultPath,
                        reason: error instanceof Error ? error.message : String(error),
                        warning: brokenNoteWarning(vaultPath)
                    })
                    continue
                }
            }
            read.set(vaultPath, properties)
            if (digest !== undefined) {
                kept.set(vaultPath, { digest, properties })
            }
        }
        this.#kept = kept
        this.#broken = broken
        return read
    }
}
