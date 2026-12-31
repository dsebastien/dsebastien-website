import { pathToFileURL } from 'node:url'
import { defineCollection } from 'astro:content'
import { contentStoreFolder, notesFolder, readPrivateProperties } from './content-store.ts'
import { notesLoader } from './notes-loader.ts'

// The cleaned notes of the content store, as a content collection. A build
// without a content store has an empty collection: that is the state of the
// public CI, which never sees the content store.
const loader =
    contentStoreFolder() === undefined
        ? { name: 'no-content-store', load: () => Promise.resolve() }
        : // A URL, not a path: Astro reads a Windows path (`C:\...`) as a
          // URL with the scheme `c:`, and the build stops.
          notesLoader(pathToFileURL(notesFolder()), () => readPrivateProperties())

export const collections = { notes: defineCollection({ loader }) }
