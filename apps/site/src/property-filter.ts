// The filter of the properties of a published note (business rule 14,
// issue 100). Four outputs read it: the properties panel, the links of the
// properties, the aliases of the title index of the search, and the
// collections of "Read next" (`collections.ts`). A later
// allow list per property key goes here, so it applies to these four. The
// meta description (`descriptions.ts`), "In short" (`note-lead.ts`), the title
// band (`note-header.ts`) and the noindex signal (`noindex.ts`) read their keys
// directly. The private properties of rule 14 never come here: the one read of
// a cleaned note removes them before every output (`private-properties.ts`,
// issue 6). Do not name them in this module: it has no dependency, because the
// code of the search page loads it too.

/** True when the outputs of the site show the property with this key. */
export type PropertyFilter = (key: string) => boolean

/** The keys that no output shows. `position` is a key of the reader of Obsidian. */
const HIDDEN = new Set(['position'])

/** The filter of the site: until an allow list exists, every key but `position` (business rule 14). */
export const isShownProperty: PropertyFilter = (key) => !HIDDEN.has(key)
