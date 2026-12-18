// The content class of a page (AI-02, AI-03, decision R179, issue 273): who
// wrote the text. A note of a note type that the list `thirdPartyNoteTypes` of
// the configuration names is the content of other people (quotes, poems,
// highlights, media); every other note, a note with no type too, every
// generated page and every canvas is the text of the author. A note of a note
// type that the list `allRightsReservedNoteTypes` names is the text of the
// author that he does not license (LIC-03, R182, issue 274: product
// documentation, transcripts); when both lists name a type, the content of
// other people wins. The class decides the `Content-Signal` header of the page
// and of its Markdown form: the resolver map marks the pages of the two classes
// that are not own text, so the Worker learns the class from the entry that it
// reads for the path anyway, with no other subrequest.

import type { ContentClass } from '@dsebastien-website/resolver'
import { LICENSE } from './site.ts'

export type { ContentClass }

/**
 * The license of a class (LIC-02, LIC-04, issue 274): what the header block of
 * the Markdown form says (`license`, and `license_url` for a license with a
 * text), and the license line of a note page of the class. A class with a
 * license names it and links to its text; a class with none has one sentence.
 * Each class is one entry of `CLASS_LICENSES`: the type makes every class
 * have one. `copyright` says whether the license line starts with the
 * copyright of the author: not on a page about the work of other people
 * (decision of the author of 2026-12-18).
 */
export type ClassLicense =
    | {
          /** The SPDX identifier of the license: the value of `license` in the header block. */
          readonly id: string
          /** The name of the license on the page: the license line says "Text under <name>". */
          readonly name: string
          /** The address of the text of the license: `license_url` and the link of the line. */
          readonly url: string
          readonly copyright: boolean
      }
    | {
          /** The value of `license` in the header block: no license from the author. */
          readonly id: string
          /** The license line of a note page of the class, after the copyright when it has one. */
          readonly line: string
          readonly copyright: boolean
      }

/** The license of each content class. */
export const CLASS_LICENSES: Readonly<Record<ContentClass, ClassLicense>> = {
    'own': {
        id: 'CC-BY-NC-SA-4.0',
        name: LICENSE,
        url: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
        copyright: true
    },
    'third-party': {
        id: 'none',
        line: 'This note is about the work of other people: no license from the author.',
        copyright: false
    },
    'all-rights-reserved': {
        id: 'all-rights-reserved',
        line: 'All rights reserved.',
        copyright: true
    }
}

/** The note types of the two classes that a list of the configuration names (R179, R182). */
export interface ClassLists {
    /** `thirdPartyNoteTypes`: the content of other people. */
    readonly thirdParty: readonly string[]
    /** `allRightsReservedNoteTypes`: the text of the author that he does not license. */
    readonly allRightsReserved: readonly string[]
}

/** No list: every note is own text. */
export const NO_CLASS_LISTS: ClassLists = { thirdParty: [], allRightsReserved: [] }

/**
 * The class of a note, from the canonical name of its note type (`undefined`
 * for a note with no type) and the lists of the configuration. A type on both
 * lists is the content of other people: a note type is in one class.
 */
export function contentClassOf(noteType: string | undefined, lists: ClassLists): ContentClass {
    if (noteType === undefined) return 'own'
    if (lists.thirdParty.includes(noteType)) return 'third-party'
    return lists.allRightsReserved.includes(noteType) ? 'all-rights-reserved' : 'own'
}
