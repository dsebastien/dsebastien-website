import { pathToFileURL } from 'node:url'
import { defineCollection } from 'astro:content'
import { glob } from 'astro/loaders'
import type { Loader } from 'astro/loaders'
import { contentStoreFolder, notesFolder } from './content-store.ts'
import { tolerantEntryTypes } from './notes-loader.ts'

// The cleaned notes of the content store, as a content collection. A build
// without a content store has an empty collection: that is the state of the
// public CI, which never sees the content store.
const notes = (): Loader => {
    const inner = glob({
        pattern: '**/*.md',
        // A URL, not a path: Astro reads a Windows path (`C:\...`) as a
        // URL with the scheme `c:`, and the build stops.
        base: pathToFileURL(notesFolder()),
        // The id of an entry is its vault path, as it is. The default id is
        // a slug, and two vault paths can give the same slug.
        generateId: ({ entry }) => entry
    })
    // A note whose properties cannot be read never stops the build (issue
    // 224): its entry has no data, and the build leaves its page out. No
    // entry holds a private property (issue 6).
    return {
        ...inner,
        load: (context) => {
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
const loader =
    contentStoreFolder() === undefined
        ? { name: 'no-content-store', load: () => Promise.resolve() }
        : notes()

export const collections = { notes: defineCollection({ loader }) }
