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
import { LICENSE } from './site.ts'

export type { ContentClass }

/**
 * The license of a class (LIC-02, LIC-04, issue 274): what the header block of
 * the Markdown form says (`license`, and `license_url` for a license with a
 * text), and the license line of a note page of the class. A class with a
 * license names it and links to its text; a class with none has one sentence.
 * A new class (LIC-03, all rights reserved) is one more entry of
 * `CLASS_LICENSES`: the type makes every class have one.
 */
export type ClassLicense =
    | {
          /** The SPDX identifier of the license: the value of `license` in the header block. */
          readonly id: string
          /** The name of the license on the page: the license line says "Text under <name>". */
          readonly name: string
          /** The address of the text of the license: `license_url` and the link of the line. */
          readonly url: string
      }
    | {
          /** The value of `license` in the header block: no license from the author. */
          readonly id: string
          /** The whole license line of a note page of the class. */
          readonly line: string
      }

/** The license of each content class. */
export const CLASS_LICENSES: Readonly<Record<ContentClass, ClassLicense>> = {
    'own': {
        id: 'CC-BY-NC-SA-4.0',
        name: LICENSE,
        url: 'https://creativecommons.org/licenses/by-nc-sa/4.0/'
    },
    'third-party': {
        id: 'none',
        line: 'This note is about the work of other people: no license from the author.'
    }
}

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
