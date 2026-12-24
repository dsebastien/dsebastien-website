import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { LINK_PREVIEW_FOLDER } from '@dsebastien-website/resolver'
import {
    entryFrom,
    PREVIEW_GENERATION,
    PREVIEW_SIZES,
    previewFileOf,
    previewKey,
    readIndex,
    writeIndex,
    type Entry
} from '../src/link-previews/previews.ts'
import { SHARED_PREVIEWS_KEY, type DeployRun, type StateStorage } from './release.ts'
import type { Place } from './shared-lock.ts'

// The link previews that every place that deploys shares (issue 290, R197):
// a build at Cloudflare starts with no cache, so its cards would differ from
// the cards of a build on a machine. One object of the bucket of the target
// (`SHARED_PREVIEWS_KEY`) holds the index and the images together, as JSON:
//
//     { "generation": 1,
//       "entries": { "<key of a target>": <entry of previews.json> },
//       "images": { "<SHA-256>.webp": "<base64>" } }
//
// Before the build, `join()` brings it into the cache of the place: for each
// target an entry with an image wins over one without, whatever their times;
// when both or none have one, the newer fetch wins (the shared one when both
// have the same time); and what only one side has is kept. A machine takes no
// failed entry: a site that refuses Cloudflare never delays its own try. Once the release is live, `share()`
// writes the entries of the targets that the build named, and nothing else:
// the address of a note that was taken down leaves the object. The cache of
// the place forgets nothing.
//
// The object is a cache and is not trusted: each entry and each image is
// checked, and a bad one is dropped. An object that is not valid is replaced;
// one that the storage could not give is never written over. A failure is a
// warning, and a warning has counts only, never an address.

/** The most characters of the object: many times its size of today. */
const LIMIT = 64 * 1024 * 1024
/** The most characters of a title of the object. */
const TITLE_LIMIT = 500
/** How far the clock of another place can be ahead, in milliseconds. */
const CLOCK_SKEW = 3_600_000

export interface SharedPreviewsOptions {
    /** The state objects of the bucket of the target. */
    readonly storage: StateStorage
    /** The cache folder of the build. */
    readonly cache: string
    /** The file into which the build writes the targets that it named (`LINK_PREVIEWS_USED`). */
    readonly used: string
    readonly now: () => Date
    readonly log: (line: string) => void
    /** The most characters of the object. */
    readonly limit?: number
    /** Where the run is. By default a machine. */
    readonly place?: Place
}

/** The previews of a run: only a run that changes the host with a build of its own shares them. */
export function sharedPreviewsFor(
    run: {
        readonly dryRun: boolean
        readonly token: string | undefined
        /** The content store that the run builds: `undefined` for `--dist`. */
        readonly contentStore: string | undefined
    },
    options: (token: string) => SharedPreviewsOptions
): DeployRun['previews'] {
    return run.dryRun || run.token === undefined || run.contentStore === undefined
        ? undefined
        : sharedPreviews(options(run.token))
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}

/** True for the bytes of the image of this name: a WebP file with this SHA-256. */
function isImage(file: string, bytes: Buffer): boolean {
    return (
        bytes.toString('latin1', 0, 4) === 'RIFF' &&
        bytes.toString('latin1', 8, 12) === 'WEBP' &&
        file === `${createHash('sha256').update(bytes).digest('hex')}.webp`
    )
}

/** The place of an image in the cache; `undefined` for a name that is not the name of an image. */
function fileOf(cache: string, name: string): string | undefined {
    return previewFileOf(cache, `/${LINK_PREVIEW_FOLDER}/${name}`)
}

/** The image of the cache folder, when it is there and is the one of its name. */
async function localImage(cache: string, name: string): Promise<Buffer | undefined> {
    const bytes = await readFile(fileOf(cache, name) ?? '').catch(() => undefined)
    return bytes !== undefined && isImage(name, bytes) ? bytes : undefined
}

/** One entry of the object, checked; `undefined` when it is not one that a build writes. */
function sharedEntry(key: string, value: unknown, now: Date): Entry | undefined {
    const target = key.startsWith('youtube:')
        ? { url: `https://www.youtube.com/watch?v=${key.slice('youtube:'.length)}`, video: true }
        : { url: key, video: false }
    const entry = previewKey(target) === key ? entryFrom(value) : undefined
    if (entry === undefined) return undefined
    const { image, title = '' } = entry
    // An entry of the future would win for ever, and would never be tried again.
    if (Date.parse(entry.fetchedAt) > now.getTime() + CLOCK_SKEW) return undefined
    if (title.length > TITLE_LIMIT) return undefined
    const known =
        image === undefined ||
        PREVIEW_SIZES.some((size) => size.width === image.width && size.height === image.height)
    return known ? entry : undefined
}

/**
 * True when the entry of the place wins over the shared one. An image wins
 * over none: it is never fetched again, so a site that refuses one place one
 * time must not remove a good card everywhere. Else the newer fetch wins.
 */
function isBetter(mine: Entry, shared: Entry): boolean {
    if ((mine.image === undefined) !== (shared.image === undefined)) {
        return mine.image !== undefined
    }
    return Date.parse(mine.fetchedAt) > Date.parse(shared.fetchedAt)
}

/** The parts of the object; `undefined` when it is not an object of this generation. */
function contentFrom(
    text: string,
    limit: number
): { entries: Record<string, unknown>; images: Record<string, unknown> } | undefined {
    if (text.length > limit) return undefined
    let value: unknown
    try {
        value = JSON.parse(text)
    } catch {
        return undefined
    }
    if (!isRecord(value) || value['generation'] !== PREVIEW_GENERATION) return undefined
    const { entries, images } = value
    return isRecord(entries) && isRecord(images) ? { entries, images } : undefined
}

/** The keys that the build named, one JSON text per line; `undefined` when it wrote no whole report. */
async function usedKeys(file: string): Promise<Set<string> | undefined> {
    try {
        const lines = (await readFile(file, 'utf8')).split('\n').filter((line) => line !== '')
        return new Set(lines.map((line) => String(JSON.parse(line))))
    } catch {
        // No detail: the message of a line that is cut could hold its address.
        return undefined
    }
}

export function sharedPreviews(options: SharedPreviewsOptions): NonNullable<DeployRun['previews']> {
    const { cache, storage, log } = options
    const limit = options.limit ?? LIMIT
    /** What the storage held before the build. Without it (no join, or a failed one), nothing is written. */
    let held: { readonly text: string | undefined } | undefined

    /** Brings the content of the object into the cache folder. It gives the count of the dropped entries. */
    async function bring(
        content: { entries: Record<string, unknown>; images: Record<string, unknown> },
        local: Map<string, Entry>
    ): Promise<number> {
        // The images of the place that are there and whole: an entry with another one is no entry.
        const whole = new Set<string>()
        let changed = false
        for (const [key, { image }] of local) {
            if (image === undefined || whole.has(image.file)) continue
            if ((await localImage(cache, image.file)) === undefined) {
                local.delete(key)
                changed = true
            } else {
                whole.add(image.file)
            }
        }
        let dropped = 0
        let taken = 0
        for (const [key, value] of Object.entries(content.entries)) {
            const entry = sharedEntry(key, value, options.now())
            const file = entry?.image?.file
            let bytes: Buffer | undefined
            if (file !== undefined && !whole.has(file)) {
                const text = Object.hasOwn(content.images, file) ? content.images[file] : undefined
                bytes = Buffer.from(typeof text === 'string' ? text : '', 'base64')
            }
            if (
                entry === undefined ||
                (file !== undefined && bytes !== undefined && !isImage(file, bytes))
            ) {
                dropped += 1
                continue
            }
            // Another place failed: that says nothing of a try of this machine.
            if (options.place !== 'cloud' && entry.failed === true && file === undefined) {
                continue
            }
            const mine = local.get(key)
            if (
                mine !== undefined &&
                (isBetter(mine, entry) || JSON.stringify(mine) === JSON.stringify(entry))
            ) {
                continue
            }
            const path = file === undefined ? undefined : fileOf(cache, file)
            if (file !== undefined && path !== undefined && bytes !== undefined) {
                await mkdir(dirname(path), { recursive: true })
                // A run that dies here leaves no half image.
                await writeFile(`${path}.tmp`, bytes)
                await rename(`${path}.tmp`, path)
                whole.add(file)
            }
            local.set(key, entry)
            taken += 1
        }
        if (changed || taken > 0) {
            await mkdir(cache, { recursive: true })
            await writeIndex(cache, local)
        }
        log(`link previews: ${String(taken)} taken from the storage, ${String(local.size)} in all`)
        return dropped
    }

    /**
     * The text of the object for these keys, and the count of the entries
     * whose image is not whole. Above the size limit, the object keeps the
     * entries but not the images, or else nothing: it is always written, so
     * that the address of a note that was taken down leaves it.
     */
    async function textFor(
        used: ReadonlySet<string>
    ): Promise<{ text: string; count: number; broken: number; cut?: string }> {
        const local = await readIndex(cache, () => undefined)
        const entries: [string, Entry][] = []
        const images = new Map<string, string>()
        let broken = 0
        for (const key of [...used].sort()) {
            const entry = local.get(key)
            if (entry === undefined) continue
            const file = entry.image?.file
            if (file !== undefined && !images.has(file)) {
                const bytes = await localImage(cache, file)
                if (bytes === undefined) {
                    broken += 1
                    continue
                }
                images.set(file, bytes.toString('base64'))
            }
            entries.push([key, entry])
        }
        const textOf = (
            some: readonly [string, Entry][],
            files: ReadonlyMap<string, string>
        ): string =>
            JSON.stringify({
                generation: PREVIEW_GENERATION,
                entries: Object.fromEntries(some),
                images: Object.fromEntries(files)
            })
        const text = textOf(entries, images)
        if (text.length <= limit) return { text, count: entries.length, broken }
        const bare = textOf(entries, new Map())
        return bare.length <= limit
            ? {
                  text: bare,
                  count: entries.length,
                  broken,
                  cut: 'the link previews are too large to share: they are shared without the images'
              }
            : {
                  text: textOf([], new Map()),
                  count: 0,
                  broken,
                  cut: 'the link previews are too large to share, also without the images: the shared object is empty'
              }
    }

    return {
        join: async () => {
            held = undefined
            // The report of an earlier build is not the one of this build.
            await rm(options.used, { force: true })
            let text: string | undefined
            try {
                text = await storage.read(SHARED_PREVIEWS_KEY)
            } catch (failure) {
                return [
                    `the shared link previews cannot be read (${messageOf(failure)}): the build used the previews of this place, and the shared ones stay as they are`
                ]
            }
            const content = text === undefined ? undefined : contentFrom(text, limit)
            if (content === undefined) {
                held = { text }
                return text === undefined
                    ? []
                    : [
                          'the shared link previews are not valid: the build used the previews of this place, and a release that is live replaces the shared ones'
                      ]
            }
            const warnings: string[] = []
            const local = await readIndex(cache, () => {
                warnings.push('the link previews of this place cannot be read: read as empty')
            })
            const dropped = await bring(content, local)
            // Only now: a cache folder that cannot be written must not empty the object.
            held = { text }
            if (dropped > 0) {
                warnings.push(
                    `the shared link previews have ${String(dropped)} entries that are not valid: they are left out`
                )
            }
            return warnings
        },
        share: async () => {
            if (held === undefined) return []
            const used = await usedKeys(options.used)
            if (used === undefined) {
                return [
                    'the build did not say which link previews it used: the shared ones stay as they are'
                ]
            }
            const { text, count, broken, cut } = await textFor(used)
            const warnings =
                broken === 0
                    ? []
                    : [
                          `${String(broken)} link previews have no whole image in the cache: they are not shared`
                      ]
            if (cut !== undefined) warnings.push(cut)
            if (text === held.text || (held.text === undefined && count === 0)) return warnings
            try {
                await storage.put(SHARED_PREVIEWS_KEY, new TextEncoder().encode(text))
                log(`link previews: ${String(count)} shared in the storage`)
            } catch (failure) {
                warnings.push(
                    `the shared link previews cannot be written (${messageOf(failure)}): the next deployment writes them`
                )
            }
            return warnings
        }
    }
}
