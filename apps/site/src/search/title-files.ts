import { createHash } from 'node:crypto'
import { compareEachCodePoint as compareCodePoints } from '../../../plugin/src/publishing/order.ts'
import { partFileName, type TitleIndex } from './titles.ts'

// The files of the title index of the search (R63, issue 100, point 8), as
// the build writes them: the keys file (`titles.json`) and one file per part.
// A part is named by its key and a hash of what it holds (`<key in
// hexadecimal>.<hash>.json`), and the keys file names the hash of each part.
// An open page of an older build keeps its keys; after a new publication a
// part that changed has another name, so the page gets a 404 in place of the
// rows of another build, and reads the keys again (`createSearch()`). The
// names come from the bytes alone: a build of the same notes writes the same
// files, and a publication renames only the parts that changed. This module
// runs in the build only: the page reads `partFileName()` of `titles.ts`.

/** The version of the keys file: 2 names the hash of each part. */
export const TITLE_KEYS_VERSION = 2

/** The hexadecimal digits of the hash in the name of a part. */
const HASH_DIGITS = 8

/** The files of the title index. */
export interface TitleFiles {
    /** The text of the keys file. */
    readonly keys: string
    /** The text of each part, by its file name without `.json`. */
    readonly parts: ReadonlyMap<string, string>
}

/**
 * The files of a title index.
 *
 */
export function titleFilesOf(index: TitleIndex): TitleFiles {
    const hashes: Record<string, string> = {}
    const parts = new Map<string, string>()
    for (const key of [...index.parts.keys()].sort(compareCodePoints)) {
        const text = JSON.stringify(index.parts.get(key) ?? [])
        // A part that was complete and is now split can keep its rows: the
        // state is in the hash too, so its name changes with it.
        const hash = createHash('sha256')
            .update(`${index.keys[key] === true ? 'complete' : 'split'}\n${text}`)
            .digest('hex')
            .slice(0, HASH_DIGITS)
        hashes[key] = hash
        parts.set(partFileName(key, hash), text)
    }
    const keys: Record<string, boolean> = {}
    for (const key of Object.keys(index.keys).sort(compareCodePoints)) {
        keys[key] = index.keys[key] === true
    }
    return {
        keys: JSON.stringify({ v: TITLE_KEYS_VERSION, keys, parts: hashes }),
        parts
    }
}

/** The version of the file of the noindex list. */
const NOINDEX_FILE_VERSION = 1

/**
 * The file of the notes that search engines must not index (R85, R103,
 * issue 275): the canonical paths, in the order that they are given. It is
 * apart from the keys file, which every search loads: its only reader is the
 * random note of the command palette (issue 122).
 */
export function noindexFileOf(noindex: readonly string[]): string {
    return JSON.stringify({ v: NOINDEX_FILE_VERSION, noindex })
}
