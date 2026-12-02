// The configuration of the publishing tool. It lives in one file of the
// content store (GATE-04 of the spec). The Rust twin is `cli/src/configuration.rs`.

import { parseJson } from './json.ts'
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
}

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
            ignoredPaths: []
        }
    }
    let value: unknown
    try {
        value = parseJson(text)
    } catch {
        throw new ConfigurationError(`${CONFIGURATION_FILE} is not JSON`)
    }
    const object = isRecord(value) ? value : {}
    refuseNearKeys(Object.keys(object))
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
    return { denyList, noindexFolders, fingerprintIgnoredProperties, ignoredPaths }
}

/** The keys that the tool reads (rule 8 of the configuration). */
const KNOWN_KEYS = ['denyList', 'fingerprintIgnoredProperties', 'ignoredPaths', 'noindexFolders']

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

/** The fold of a key: small ASCII letters, no `_` and no `-`, and one `s` at its end left out. */
function foldOfKey(key: string): string {
    const folded = key.replace(/[A-Z]/gu, (letter) => letter.toLowerCase()).replace(/[_-]/gu, '')
    return folded.endsWith('s') ? folded.slice(0, -1) : folded
}

/** True when the two texts of ASCII are one edit apart or less (Levenshtein). */
function withinOneEdit(one: string, two: string): boolean {
    if (Math.abs(one.length - two.length) > 1) {
        return false
    }
    let row = Array.from({ length: two.length + 1 }, (_, index) => index)
    for (let at = 1; at <= one.length; at++) {
        const next = [at]
        for (let to = 1; to <= two.length; to++) {
            const cost = one[at - 1] === two[to - 1] ? 0 : 1
            next.push(
                Math.min((row[to] ?? 0) + 1, (next[to - 1] ?? 0) + 1, (row[to - 1] ?? 0) + cost)
            )
        }
        row = next
    }
    return (row[two.length] ?? 2) <= 1
}

/**
 * Stops on a key that is close to a key of the tool but is not it, or that
 * holds a character outside U+0020 to U+007E (rule 8 of the configuration):
 * a guard under a near name would read as no list. Every other key is kept.
 */
function refuseNearKeys(keys: readonly string[]): void {
    for (const key of sortByCodePoint([...keys])) {
        if (KNOWN_KEYS.includes(key)) {
            continue
        }
        if (!/^[ -~]*$/u.test(key)) {
            throw new ConfigurationError(
                `${CONFIGURATION_FILE}: a key holds a character outside U+0020 to U+007E, which no key of the configuration has`
            )
        }
        const near = KNOWN_KEYS.find((known) => withinOneEdit(foldOfKey(key), foldOfKey(known)))
        if (near !== undefined) {
            throw new ConfigurationError(
                `${CONFIGURATION_FILE}: the key "${key}" is not a key of the configuration, but it is close to "${near}": a guard under another name guards nothing. Write "${near}", or give the key a name that is not close to a key of the tool`,
                `${CONFIGURATION_FILE}: a key is close to a key of the configuration`
            )
        }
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
