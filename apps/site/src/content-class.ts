// The content class of a page (AI-02, AI-03, decision R179, issue 273): who
// wrote the text. A note of a note type that the list `thirdPartyNoteTypes` of
// the configuration names is the content of other people (quotes, poems,
// highlights, media); every other note, a note with no type too, every
// generated page and every canvas is the text of the author. The class decides
// the `Content-Signal` header of the page and of its Markdown form: the
// resolver map marks the pages of the first class (`thirdParty`), so the Worker
// learns the class from the entry that it reads for the path anyway, with no
// other subrequest.

import type { ContentClass } from '@dsebastien-website/resolver'

export type { ContentClass }

/**
 * The class of a note, from the canonical name of its note type (`undefined`
 * for a note with no type) and the list of the configuration.
 */
export function contentClassOf(
    noteType: string | undefined,
    thirdPartyNoteTypes: readonly string[]
): ContentClass {
    return noteType !== undefined && thirdPartyNoteTypes.includes(noteType) ? 'third-party' : 'own'
}
