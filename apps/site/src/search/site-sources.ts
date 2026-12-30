import type { SearchSources } from './engine.ts'
import { pagefindEngine } from './full-text.ts'
import { partFileName, type PartRow } from './titles.ts'

// The sources of the search over the files of the site (decision R63): the
// keys and the parts of the title index, and the full text of Pagefind. The
// search page and the command palette (issue 122) read them. The keys file
// names the hash of each part (issue 100, point 8): a part that answers 404
// belongs to an older build than the page, so the sources forget the keys,
// and the search reads them again (`createSearch()`).

/** How a source reads a file of the site: the `fetch` of the page, or the static files of the Worker. */
export type Get = (url: string) => Promise<Response>

/** The `fetch` of the host, looked up at each read. */
const hostFetch: Get = (url) => fetch(url)

async function fetchJson(get: Get, url: string): Promise<unknown> {
    const answer = await get(url)
    if (!answer.ok) {
        throw new Error(`${url}: ${String(answer.status)}`)
    }
    return answer.json()
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The sources of the site: the search, and the notes that search engines must not index. */
export interface SiteSources extends SearchSources {
    /** The canonical paths of the notes that say noindex (R85, R103), from their own file (issue 275). */
    noindex(): Promise<readonly string[]>
}

/** The sources of the title index: the keys, the parts and the noindex list. */
export type TitleSources = Omit<SiteSources, 'fullText'>

/**
 * The sources of the title index over the files of the site. The Worker of
 * the agent search (issue 218) reads the same files with the same code, from
 * its static files.
 *
 * @param titles the folder of the title index (`TITLES_FOLDER`)
 * @param get how a file is read; by default the `fetch` of the host
 */
export function titleSources(titles: string, get: Get = hostFetch): TitleSources {
    // The keys file is read one time; a failed read is tried again at the next use.
    let read: Promise<unknown> | undefined
    const keysFile = (): Promise<unknown> => {
        if (read !== undefined) return read
        const reading: Promise<unknown> = fetchJson(get, `${titles}.json`).catch(
            (error: unknown) => {
                if (read === reading) read = undefined
                throw error
            }
        )
        read = reading
        return reading
    }
    /** Forgets the keys file of this read, not a newer one. */
    const forget = (of: Promise<unknown>): void => {
        if (read === of) read = undefined
    }
    /** The read of the keys file that gave each set of keys: a part takes the names of its keys. */
    const readOf = new WeakMap<object, Promise<unknown>>()
    return {
        async noindex() {
            // Its own file, read when it is asked for: no search asks for it.
            const index = await fetchJson(
                get,
                `${titles.slice(0, titles.lastIndexOf('/'))}/noindex.json`
            )
            const paths = isRecord(index) ? index['noindex'] : undefined
            return Array.isArray(paths)
                ? paths.filter((path): path is string => typeof path === 'string')
                : []
        },
        async keys() {
            const of = keysFile()
            const index = await of
            if (!isRecord(index) || !isRecord(index['keys'])) {
                throw new Error('the title index has no keys')
            }
            const keys: Record<string, boolean> = {}
            for (const [key, complete] of Object.entries(index['keys'])) {
                keys[key] = complete === true
            }
            readOf.set(keys, of)
            return keys
        },
        async part(key, keys) {
            const of = (keys === undefined ? undefined : readOf.get(keys)) ?? keysFile()
            const index = await of
            const hashes = isRecord(index) ? index['parts'] : undefined
            const hash = isRecord(hashes) ? hashes[key] : undefined
            if (typeof hash !== 'string') {
                // The keys of the search are not the keys of this file: they are older.
                forget(of)
                return undefined
            }
            const url = `${titles}/${partFileName(key, hash)}.json`
            const answer = await get(url)
            if (answer.status === 404) {
                // A new publication renamed the part: these keys are old.
                forget(of)
                return undefined
            }
            if (!answer.ok) {
                throw new Error(`${url}: ${String(answer.status)}`)
            }
            const rows: unknown = await answer.json()
            if (!Array.isArray(rows)) {
                throw new Error(`the part "${key}" of the title index is not a list`)
            }
            return rows.filter(
                (row): row is PartRow =>
                    Array.isArray(row) &&
                    row.length >= 2 &&
                    row.length <= 4 &&
                    row.every((cell) => typeof cell === 'string')
            )
        }
    }
}

/**
 * The sources of the search over the files of the site.
 *
 * @param titles the folder of the title index (`TITLES_FOLDER`)
 * @param fullText the folder of the full-text index, with a slash at the end (`FULL_TEXT_BASE`)
 */
export function siteSources(titles: string, fullText: string): SiteSources {
    return { ...titleSources(titles), fullText: pagefindEngine(fullText) }
}
