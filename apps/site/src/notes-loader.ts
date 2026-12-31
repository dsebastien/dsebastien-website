// The content collection of the notes (issue 224): the glob loader of Astro
// reads the properties of each cleaned note, and one note whose properties
// cannot be read (a key written two times) would stop the whole build. The
// entry types of the collection give such a note no data instead: the build
// leaves its page out, and the deploy report names it (`note-properties.ts`).
// The loader reads the files of the content store itself, so the entry types
// give the reader of Astro the public text of a note, as the one read of a
// cleaned note does (issue 6, R217): no entry holds a private property.

import { glob, type Loader } from 'astro/loaders'
import { isCloudBuild } from './build-environment.ts'
import { PRIVATE_PROPERTIES, publicTextOf } from './private-properties.ts'

/** What the loader gives an entry type to read one file. */
interface EntryInput {
    readonly contents: string
    readonly fileUrl: URL
}

/** An entry type of Astro: the reader of the data and of the body of one file. */
interface EntryType {
    readonly getEntryInfo: (input: EntryInput) => Promise<unknown>
}

function isEntryType(value: unknown): value is EntryType {
    return (
        typeof value === 'object' &&
        value !== null &&
        typeof (value as { getEntryInfo?: unknown }).getEntryInfo === 'function'
    )
}

/** The entry types of a collection, whose reader gets the public text of a note and never throws. */
export function tolerantEntryTypes<Type>(
    types: ReadonlyMap<string, Type>,
    environment: Readonly<Record<string, string | undefined>> = process.env
): Map<string, Type> {
    const tolerant = new Map<string, Type>()
    for (const [extension, type] of types) {
        if (!isEntryType(type)) {
            tolerant.set(extension, type)
            continue
        }
        tolerant.set(extension, {
            ...type,
            getEntryInfo: async (input: EntryInput): Promise<unknown> => {
                try {
                    const contents = publicTextOf(input.contents, PRIVATE_PROPERTIES)
                    return await type.getEntryInfo({ ...input, contents })
                } catch (error) {
                    console.warn(
                        isCloudBuild(environment)
                            ? '[broken-notes] the properties of a note cannot be read, so its page is left out'
                            : `[broken-notes] the properties of ${input.fileUrl.pathname} cannot be read, so its page is left out: ${error instanceof Error ? error.message : String(error)}`
                    )
                    return { data: {}, body: '', slug: '', rawData: '' }
                }
            }
        })
    }
    return tolerant
}

/**
 * The loader of the cleaned notes in this folder: the glob loader of Astro
 * with the tolerant entry types. A note whose properties cannot be read never
 * stops the build (issue 224): its entry has no data, and the build leaves its
 * page out. No entry holds a private property (issue 6).
 *
 * @param base the folder of the cleaned notes
 */
export function notesLoader(base: URL): Loader {
    const inner = glob({
        pattern: '**/*.md',
        base,
        // The id of an entry is its vault path, as it is. The default id is
        // a slug, and two vault paths can give the same slug.
        generateId: ({ entry }) => entry
    })
    return {
        ...inner,
        load: (context) => {
            // Astro reads a note again only when its file changed, so the entry
            // of a note that was refused one time would stay without its text,
            // also when the reader or the list of private properties changed.
            for (const [id, { body }] of context.store.entries()) {
                if (body === undefined || body === '') context.store.delete(id)
            }
            // The entry types are a part of the context that Astro does not type.
            const types: unknown = Reflect.get(context, 'entryTypes')
            return inner.load(
                types instanceof Map
                    ? Object.assign({}, context, {
                          entryTypes: tolerantEntryTypes(types as ReadonlyMap<string, unknown>)
                      })
                    : context
            )
        }
    }
}
