// The configuration of the publishing tool. It lives in one file of the
// content store (GATE-04 of the spec). The Rust twin is `cli/src/configuration.rs`.

import { parseJson } from './json.ts'
import { isNamePattern } from './glob.ts'
import { foldedForm } from './names.ts'
import { isCanonicalName } from './note-types.ts'
import { sortByCodePoint } from './order.ts'

/** The path of the configuration in the content store. */
export const CONFIGURATION_FILE = 'configuration.json'

/** True when the text is a path inside a vault: relative, with `/`, and with no part that leaves a folder. */
export function isVaultPath(path: string): boolean {
    const parts = path.split('/')
    return (
        path !== '' &&
        !path.includes('\\') &&
        parts.every((part) => part !== '' && part !== '.' && part !== '..')
    )
}

export interface Configuration {
    /** The vault folders whose notes can never be published. */
    readonly denyList: readonly string[]
    /**
     * The vault folders whose notes are published but say `noindex` (R103):
     * the site build applies them; the publishing tool only checks them.
     */
    readonly noindexFolders: readonly string[]
    /**
     * The properties that the fingerprint of a note leaves out (R108), each
     * one time, in the order of the code points. No key: `created` and
     * `updated`.
     */
    readonly fingerprintIgnoredProperties: readonly string[]
    /**
     * The list of ignored vault paths (R129): the guard of a canvas, which
     * has no properties. Each entry ends in `.canvas`, one time, in the
     * order of the file. No key: an empty list.
     */
    readonly ignoredPaths: readonly string[]
    /**
     * The home topics (R153): the tags that the home page shows as its
     * topics, in their order. The site build applies them; the publishing
     * tool only checks them. No key: an empty list, and the home page keeps
     * its automatic topics.
     */
    readonly homeTopics: readonly string[]
    /**
     * The name patterns (R175): globs on the name of a note or of a canvas,
     * without its folder and its `.md` (`.canvas`). A file whose name one of
     * them matches is never published. No key: an empty list.
     */
    readonly namePatterns: readonly string[]
    /**
     * The note types that are never published (R176): canonical names of the
     * Starter Kit, each one time, in the order of the file. A note of such a
     * type is under a guard, as a note of the deny list is. No key: an empty
     * list, and no question about the types of the new notes.
     */
    readonly excludedNoteTypes: readonly string[]
    /**
     * The note types of the content of other people (R179, issue 273):
     * canonical names of the Starter Kit, each one time, in the order of the
     * file. The build gives a note of such a type the third-party content
     * class (`ai-train=no`); every other note is the text of the author. It
     * is no guard: the site build applies it and the publishing tool only
     * checks it. No key: an empty list, and every note is the text of the
     * author.
     */
    readonly thirdPartyNoteTypes: readonly string[]
    /**
     * The note types of the text of the author that he does not license
     * (R182, issue 274): canonical names of the Starter Kit, each one time, in
     * the order of the file, such as product documentation and transcripts.
     * The build gives a note of such a type the class "all rights reserved"
     * (`ai-train=no`), unless `thirdPartyNoteTypes` also names the type: the
     * content of other people wins. It is no guard: the site build applies it
     * and the publishing tool only checks it. No key: an empty list.
     */
    readonly allRightsReservedNoteTypes: readonly string[]
    /**
     * The private properties (R218, issue 6): the properties that no output of
     * the site shows, in the order of the file. The site build applies them;
     * the publishing tool only checks them. No key:
     * `DEFAULT_PRIVATE_PROPERTIES`. An empty list is a choice of the author:
     * nothing is hidden.
     */
    readonly privateProperties: readonly string[]
}

/** The private properties when the configuration names none (R217): never an empty list. */
export const DEFAULT_PRIVATE_PROPERTIES: readonly string[] = ['lent_to', 'pledged_via']

/**
 * The properties that a page needs (R218): its title, its description, its
 * dates, its language, its tags, its other names, its original on the main
 * site and its noindex, and the properties that steer the publishing tool. They
 * can never be private. Each is in its folded form.
 */
export const NEEDED_PROPERTIES: readonly string[] = [
    'aliases',
    'created',
    'description',
    'language',
    'public_ghost_blog_news_ignore',
    'public_ghost_blog_news_url',
    'public_note',
    'publish_ignore',
    'publish_noindex',
    'tags',
    'title',
    'updated',
    'url'
]

/** The properties that the fingerprint of a note leaves out when the configuration names none (R108). */
export const DEFAULT_FINGERPRINT_IGNORED_PROPERTIES: readonly string[] = ['created', 'updated']

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Reads the configuration from the text of its file. A content store without
 * the file has an empty deny list. The list `noindexFolders` is optional. It
 * throws when the text is not a valid configuration: a wrong deny list must
 * never be read as an empty one.
 */
export function parseConfiguration(text: string | undefined): Configuration {
    if (text === undefined) {
        return {
            denyList: [],
            noindexFolders: [],
            fingerprintIgnoredProperties: DEFAULT_FINGERPRINT_IGNORED_PROPERTIES,
            ignoredPaths: [],
            homeTopics: [],
            namePatterns: [],
            excludedNoteTypes: [],
            thirdPartyNoteTypes: [],
            allRightsReservedNoteTypes: [],
            privateProperties: DEFAULT_PRIVATE_PROPERTIES
        }
    }
    let value: unknown
    try {
        value = parseJson(text)
    } catch {
        throw new ConfigurationError(`${CONFIGURATION_FILE} is not JSON`)
    }
    const object = isRecord(value) ? value : {}
    refuseUnknownKeys(Object.keys(object))
    const denyList = foldersOf(object['denyList'], 'deny list')
    // An optional list (R103), but a wrong one is never read as an empty one.
    const noindexFolders =
        'noindexFolders' in object ? foldersOf(object['noindexFolders'], 'noindex folders') : []
    // An optional list (R108): the same on every device, as it lives in the content store.
    const fingerprintIgnoredProperties =
        'fingerprintIgnoredProperties' in object
            ? propertyNamesOf(object['fingerprintIgnoredProperties'])
            : DEFAULT_FINGERPRINT_IGNORED_PROPERTIES
    // An optional list (R129), read to fail closed: a wrong one stops every run.
    const ignoredPaths = 'ignoredPaths' in object ? canvasesOf(object['ignoredPaths']) : []
    // An optional list (R153), but a wrong one is never read as an empty one.
    const homeTopics = 'homeTopics' in object ? homeTopicsOf(object['homeTopics']) : []
    // An optional list (R175), read to fail closed: a wrong one stops every run.
    const namePatterns = 'namePatterns' in object ? namePatternsOf(object['namePatterns']) : []
    // An optional list (R176), read to fail closed: a wrong one stops every run.
    const excludedNoteTypes =
        'excludedNoteTypes' in object
            ? noteTypeNamesOf(object['excludedNoteTypes'], 'excluded note types')
            : []
    // An optional list (R179), but a wrong one is never read as an empty one.
    const thirdPartyNoteTypes =
        'thirdPartyNoteTypes' in object
            ? noteTypeNamesOf(object['thirdPartyNoteTypes'], 'third-party note types')
            : []
    // An optional list (R182), but a wrong one is never read as an empty one.
    const allRightsReservedNoteTypes =
        'allRightsReservedNoteTypes' in object
            ? noteTypeNamesOf(
                  object['allRightsReservedNoteTypes'],
                  'all-rights-reserved note types'
              )
            : []
    // An optional list (R218): no key is the start value, and a wrong list is
    // never read as an empty one, which would hide nothing.
    const privateProperties =
        'privateProperties' in object
            ? privatePropertiesOf(object['privateProperties'])
            : DEFAULT_PRIVATE_PROPERTIES
    return {
        denyList,
        noindexFolders,
        fingerprintIgnoredProperties,
        ignoredPaths,
        homeTopics,
        namePatterns,
        excludedNoteTypes,
        thirdPartyNoteTypes,
        allRightsReservedNoteTypes,
        privateProperties
    }
}

/** The keys that the tool reads (rule 8 of the configuration). */
const KNOWN_KEYS = [
    'allRightsReservedNoteTypes',
    'denyList',
    'excludedNoteTypes',
    'fingerprintIgnoredProperties',
    'homeTopics',
    'ignoredPaths',
    'namePatterns',
    'noindexFolders',
    'privateProperties',
    'thirdPartyNoteTypes'
]

/** How to write the name of a private property. */
export const PROPERTY_FORM =
    'Write the name as the note does, with no space and no colon at its start or end, such as "lent_to"'

/**
 * What the name of a property never has at its start or its end: a space of
 * any kind, a colon, or a character that does not show and that a copied text
 * can bring (a soft hyphen, a joiner, a mark of the direction of the text).
 * Inside a name some of them are right: an emoji can hold a joiner. U+FE0F is
 * not one of them, because an emoji can end with it.
 */
const NEVER_AT_AN_END =
    '[\\p{White_Space}:\\u00AD\\u061C\\u180E\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u206F\\uFEFF]'

/** A text that is no name of a property: the rule of the two ends, and a control character or a space of no width anywhere. */
const NOT_A_PROPERTY_NAME = new RegExp(
    `^${NEVER_AT_AN_END}|${NEVER_AT_AN_END}$|[\\p{Cc}\\u200B\\u2060\\uFEFF]`,
    'u'
)

/**
 * True when the text is the name of a property, for the private properties
 * (R218). A name can hold spaces, quotes and signs, as in Obsidian. A colon or
 * a character that does not show at an end is the mistake of a copied line:
 * the property has no such name, so the entry would hide nothing.
 */
export function isPropertyName(text: string): boolean {
    return text !== '' && !NOT_A_PROPERTY_NAME.test(text)
}

/** True when a page needs the property, in any letter case and Unicode form: it can never be private. */
export function isNeededProperty(name: string): boolean {
    return NEEDED_PROPERTIES.includes(foldedForm(name))
}

/** Why a property that a page needs cannot be private. */
export function neededPropertyText(name: string): string {
    return `the site needs the property "${name}", so it cannot be hidden`
}

/**
 * The names of the list `privateProperties`, in their order, or an error
 * (rule 14 of the configuration): each entry, in its order, must be the name
 * of a property and no property that a page needs, and the list names one
 * property one time, in any letter case and Unicode form.
 */
function privatePropertiesOf(list: unknown): readonly string[] {
    if (
        !Array.isArray(list) ||
        !list.every((name: unknown): name is string => typeof name === 'string')
    ) {
        throw new ConfigurationError(
            `${CONFIGURATION_FILE}: the private properties must be a list of property names`
        )
    }
    const seen = new Set<string>()
    for (const name of list) {
        if (!isPropertyName(name)) {
            throw new ConfigurationError(
                `${CONFIGURATION_FILE}: the private properties entry "${name}" is not a property name. ${PROPERTY_FORM}`,
                `${CONFIGURATION_FILE}: an entry of the private properties is not a property name`
            )
        }
        if (isNeededProperty(name)) {
            throw new ConfigurationError(
                `${CONFIGURATION_FILE}: ${neededPropertyText(name)}`,
                `${CONFIGURATION_FILE}: an entry of the private properties is a property that the site needs`
            )
        }
        const folded = foldedForm(name)
        if (seen.has(folded)) {
            throw new ConfigurationError(
                `${CONFIGURATION_FILE}: the private properties name "${name}" two times`,
                `${CONFIGURATION_FILE}: the private properties name an entry two times`
            )
        }
        seen.add(folded)
    }
    return list
}

/** How to write a name pattern. */
export const PATTERN_FORM = 'Write a pattern for the name of a note, such as "Draft *"'

/** How to write a tag of the home topics. */
export const TAG_FORM = 'Write a tag as the vault writes it, without "#", such as "garden/compost"'

/** A character that a tag never holds: its hash, a space of any kind, or a control character. */
const NOT_IN_A_TAG = /[#\p{White_Space}\p{Cc}]/u

/**
 * True when the text is a tag as the vault writes it, for the home topics
 * (R153): no `#`, no space of any kind and no control character, with levels
 * split by `/`, none of them empty. A tag that no published note has is no
 * error: the home page leaves it out.
 */
export function isTopicTag(text: string): boolean {
    return !NOT_IN_A_TAG.test(text) && text.split('/').every((level) => level !== '')
}

/**
 * The tags of the list `homeTopics`, in their order, or an error (rule 9 of
 * the configuration): each entry, in its order, must be a tag, and the list
 * names one tag one time, in any letter case and Unicode form (one tag, one
 * tag page).
 */
function homeTopicsOf(list: unknown): readonly string[] {
    if (
        !Array.isArray(list) ||
        !list.every((tag: unknown): tag is string => typeof tag === 'string')
    ) {
        throw new ConfigurationError(
            `${CONFIGURATION_FILE}: the home topics must be a list of tags`
        )
    }
    const seen = new Set<string>()
    for (const tag of list) {
        if (!isTopicTag(tag)) {
            throw new ConfigurationError(
                `${CONFIGURATION_FILE}: the home topics entry "${tag}" is not a tag. ${TAG_FORM}`,
                `${CONFIGURATION_FILE}: an entry of the home topics is not a tag`
            )
        }
        const folded = foldedForm(tag)
        if (seen.has(folded)) {
            throw new ConfigurationError(
                `${CONFIGURATION_FILE}: the home topics name "${tag}" two times`,
                `${CONFIGURATION_FILE}: the home topics name an entry two times`
            )
        }
        seen.add(folded)
    }
    return list
}

/** How to write the name of a note type. */
export const NOTE_TYPE_FORM = 'Write a name as the Starter Kit writes it, such as "permanent-notes"'

/**
 * The names of the list `excludedNoteTypes`, `thirdPartyNoteTypes` or
 * `allRightsReservedNoteTypes`, in their order, or an error (rules 11, 12 and
 * 13 of the configuration): each entry
 * must be a canonical name of a note type, and the list names one type one
 * time. A type that the Starter Kit no longer knows is no error: it guards
 * nothing. `label` is how the messages call the list.
 */
function noteTypeNamesOf(list: unknown, label: string): readonly string[] {
    if (
        !Array.isArray(list) ||
        !list.every((name: unknown): name is string => typeof name === 'string')
    ) {
        throw new ConfigurationError(
            `${CONFIGURATION_FILE}: the ${label} must be a list of note type names`
        )
    }
    const seen = new Set<string>()
    for (const name of list) {
        if (!isCanonicalName(name)) {
            throw new ConfigurationError(
                `${CONFIGURATION_FILE}: the ${label} entry "${name}" is not a note type name. ${NOTE_TYPE_FORM}`,
                `${CONFIGURATION_FILE}: an entry of the ${label} is not a note type name`
            )
        }
        if (seen.has(name)) {
            throw new ConfigurationError(
                `${CONFIGURATION_FILE}: the ${label} name "${name}" two times`,
                `${CONFIGURATION_FILE}: the ${label} name an entry two times`
            )
        }
        seen.add(name)
    }
    return list
}

/**
 * The patterns of the list `namePatterns`, in their order, or an error (rule
 * 10 of the configuration): each entry, in its order, must be a text that is
 * not empty and has no `/`, and the list names one pattern one time, in the
 * composed Unicode form. The letter case counts: two patterns of another case
 * are two patterns.
 */
function namePatternsOf(list: unknown): readonly string[] {
    if (
        !Array.isArray(list) ||
        !list.every((pattern: unknown): pattern is string => typeof pattern === 'string')
    ) {
        throw new ConfigurationError(
            `${CONFIGURATION_FILE}: the name patterns must be a list of patterns`
        )
    }
    const seen = new Set<string>()
    for (const pattern of list) {
        if (pattern === '') {
            throw new ConfigurationError(
                `${CONFIGURATION_FILE}: a name pattern is empty. ${PATTERN_FORM}`,
                `${CONFIGURATION_FILE}: a name pattern is empty`
            )
        }
        if (!isNamePattern(pattern)) {
            throw new ConfigurationError(
                `${CONFIGURATION_FILE}: the name pattern "${pattern}" has a "/", but a pattern reads the name alone, with no folder. Write a pattern such as "Draft *"`,
                `${CONFIGURATION_FILE}: a name pattern has a "/"`
            )
        }
        const composed = pattern.normalize('NFC')
        if (seen.has(composed)) {
            throw new ConfigurationError(
                `${CONFIGURATION_FILE}: the name patterns name "${pattern}" two times`,
                `${CONFIGURATION_FILE}: the name patterns name an entry two times`
            )
        }
        seen.add(composed)
    }
    return list
}

/**
 * A refusal of the configuration. `kind` is the fault with no entry of a list
 * and no key: the build of the site prints it, and a build log can be public.
 */
export class ConfigurationError extends Error {
    override readonly name = 'ConfigurationError'
    readonly kind: string
    constructor(message: string, kind: string = message) {
        super(message)
        this.kind = kind
    }
}

/**
 * Stops on a key at the top of the file that the tool does not know (rule 8
 * of the configuration): the file of the guards, so such a key can be a guard
 * that this version would not apply, such as a near name of `ignoredPaths`.
 * The first such key in the order of the code points gives the message.
 */
function refuseUnknownKeys(keys: readonly string[]): void {
    const unknown = sortByCodePoint(keys.filter((key) => !KNOWN_KEYS.includes(key)))[0]
    if (unknown !== undefined) {
        throw new ConfigurationError(
            `${CONFIGURATION_FILE}: the key "${unknown}" is not a key of this version of the tool, and a key that the tool does not know can be a guard that it would not apply. Correct the key, or update the tool`,
            `${CONFIGURATION_FILE}: a key is not a key of this version of the tool`
        )
    }
}

/**
 * The canvases of the list `ignoredPaths`, or an error (rule 6 of the
 * configuration): each entry, in its order, must be a vault path, end in
 * `.canvas` and be on the list one time.
 */
function canvasesOf(list: unknown): readonly string[] {
    if (
        !Array.isArray(list) ||
        !list.every((path: unknown): path is string => typeof path === 'string')
    ) {
        throw new ConfigurationError(
            `${CONFIGURATION_FILE}: the ignored paths must be a list of canvases`
        )
    }
    const seen = new Set<string>()
    for (const path of list) {
        if (!isVaultPath(path)) {
            throw new ConfigurationError(
                `${CONFIGURATION_FILE}: the ignored paths entry "${path}" is not a vault path. Write a canvas as "Folder/Board.canvas"`,
                `${CONFIGURATION_FILE}: an entry of the ignored paths is not a vault path`
            )
        }
        // A note has its own guard; any other entry would guard nothing.
        if (!path.endsWith('.canvas')) {
            throw new ConfigurationError(
                `${CONFIGURATION_FILE}: the ignored paths entry "${path}" is not a canvas: its name does not end in .canvas. A note is guarded by its publish_ignore property`,
                `${CONFIGURATION_FILE}: an entry of the ignored paths is not a canvas: its name does not end in .canvas. A note is guarded by its publish_ignore property`
            )
        }
        if (seen.has(path)) {
            throw new ConfigurationError(
                `${CONFIGURATION_FILE}: the ignored paths name "${path}" two times`,
                `${CONFIGURATION_FILE}: the ignored paths name an entry two times`
            )
        }
        seen.add(path)
    }
    return list
}

/** The text with the small letters of ASCII in the place of the capital ones, and every other character as it is. */
function asciiLower(text: string): string {
    return text.replace(/[A-Z]/gu, (letter) => letter.toLowerCase())
}

/**
 * The names of the list `fingerprintIgnoredProperties`, in the small ASCII
 * letters, each one time and sorted, or an error.
 */
function propertyNamesOf(list: unknown): readonly string[] {
    if (
        !Array.isArray(list) ||
        !list.every((name: unknown): name is string => typeof name === 'string' && name !== '')
    ) {
        throw new ConfigurationError(
            `${CONFIGURATION_FILE}: the fingerprint ignored properties must be a list of property names`
        )
    }
    // Obsidian reads a name in any case: the small ASCII letters, as the removal compares them.
    return sortByCodePoint([...new Set(list.map(asciiLower))])
}

/** The folders of a list of the configuration, or an error that names the list. */
function foldersOf(list: unknown, name: string): readonly string[] {
    if (
        !Array.isArray(list) ||
        !list.every((folder: unknown): folder is string => typeof folder === 'string')
    ) {
        throw new ConfigurationError(`${CONFIGURATION_FILE}: the ${name} must be a list of folders`)
    }
    // An entry in another form would match no note: the guard would be open,
    // or the notes of a noindex folder would stay in the index.
    const wrong = list.find((folder) => !isVaultPath(folder))
    if (wrong !== undefined) {
        throw new ConfigurationError(
            `${CONFIGURATION_FILE}: the ${name} entry "${wrong}" is not a vault path. Write a folder as "Folder/Sub folder"`,
            `${CONFIGURATION_FILE}: an entry of the ${name} is not a vault path`
        )
    }
    return list
}

/** The text of the configuration. It throws when the copy has none. */
export async function configurationText(device: {
    readonly store: { read(path: string): Promise<string | undefined> }
}): Promise<string> {
    const text = await device.store.read(CONFIGURATION_FILE)
    if (text === undefined) {
        // A wrong folder must never read as a content store with an empty
        // deny list: every private folder would be a candidate (R67).
        throw new Error(
            `the copy of the content store has no ${CONFIGURATION_FILE} in its last commit: the folder is not the copy of the content store, or the content store has no configuration yet. Add ${CONFIGURATION_FILE} with the deny list ("denyList"), commit it and push it`
        )
    }
    return text
}
