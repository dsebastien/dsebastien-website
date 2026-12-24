import { createHash } from 'node:crypto'
import { readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'

// The cap of the full-text fragments (issue 275, decision R189). Pagefind
// keeps the whole text of a page in its fragment, and a first search loads
// the fragments of its first hits, so one long note weighed up to 91 KB with
// gzip. After the build of the index, this step cuts the text of each
// fragment over the cap at the end of a word. The index is not cut: a word
// past the cut still finds the note, and the page then shows the start of
// the note as its excerpt (`full-text.ts`). A fragment is named by a hash of
// its bytes, which the metadata of the index names, so a cut fragment gets a
// new name in the same form, and the metadata gets one too (its name is in
// `pagefind-entry.json`): a file of these names never changes its bytes.

/** The most characters of text that a fragment keeps (UTF-16 code units, as JavaScript counts them). */
export const FRAGMENT_TEXT_CAP = 16_384

/** What a Pagefind file holds after gzip: this signature, then its data. */
const SIGNATURE = new TextEncoder().encode('pagefind_dcd')

/** The shortest hash of a fragment name, as Pagefind writes them. */
const FRAGMENT_HASH = 7

/** The hash of the name of the metadata, as Pagefind writes it. */
const META_HASH = 10

/** The most files that the step reads at once: on the live size, 128 took 1.1 s and 32 took 1.6 s. */
const READS_AT_ONCE = 128

/** Whether a character ends a word in the text of a fragment, as Pagefind splits it. */
function separatorTest(text: string): (character: string) => boolean {
    return text.includes('\u200B')
        ? (character) => character === '\u200B'
        : (character) => /[^\S\uFEFF]/u.test(character)
}

/** The number of words of the text of a fragment, as Pagefind counts the places of its words. */
function wordCount(text: string): number {
    return text.includes('\u200B')
        ? text.split('\u200B').length
        : text.split(/[^\S\uFEFF]+/u).length
}

/**
 * A text cut to `cap` characters at most, at the end of its last whole word;
 * a first word longer than the cap is cut at the cap, never inside a character.
 */
export function cutText(text: string, cap: number = FRAGMENT_TEXT_CAP): string {
    if (text.length <= cap) return text
    const separator = separatorTest(text)
    for (let end = cap; end > 0; end -= 1) {
        if (separator(text.charAt(end))) {
            const cut = text.slice(0, end)
            const trimmed = cut.replace(/[^\S\uFEFF]+$/u, '')
            return trimmed === '' ? cut : trimmed
        }
    }
    const code = text.charCodeAt(cap - 1)
    return text.slice(0, code >= 0xd800 && code <= 0xdbff ? cap - 1 : cap)
}

/** The data of a Pagefind file: gzip, then the signature. */
function dataOf(bytes: Uint8Array, file: string): Uint8Array {
    const data = gunzipSync(bytes)
    if (!SIGNATURE.every((byte, at) => data[at] === byte)) {
        throw new Error(`the full-text file ${file} has no Pagefind signature`)
    }
    return data.subarray(SIGNATURE.length)
}

/** A Pagefind file of this data. */
function fileOf(data: Uint8Array): Uint8Array {
    const whole = new Uint8Array(SIGNATURE.length + data.length)
    whole.set(SIGNATURE)
    whole.set(data, SIGNATURE.length)
    return gzipSync(whole, { level: 9 })
}

/** The hash of data as Pagefind writes it in a name: SHA-1, each byte in hexadecimal digits with no leading zero. */
function hashOf(data: Uint8Array): string {
    return Array.from(createHash('sha1').update(data).digest(), (byte) => byte.toString(16)).join(
        ''
    )
}

/** The size in the gzip trailer: the bytes of the data, with the signature. */
function dataSize(bytes: Uint8Array): number {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    return bytes.length < 4 ? 0 : view.getUint32(bytes.length - 4, true)
}

/** A fragment with its text cut to the cap and without the anchors past it; `undefined` when it fits. */
function cappedFragment(fragment: unknown, cap: number, file: string): object | undefined {
    if (typeof fragment !== 'object' || fragment === null) {
        throw new Error(`the full-text fragment ${file} has another form`)
    }
    const content: unknown = Reflect.get(fragment, 'content')
    const anchors: unknown = Reflect.get(fragment, 'anchors')
    if (typeof content !== 'string' || !Array.isArray(anchors)) {
        throw new Error(`the full-text fragment ${file} has another form`)
    }
    if (content.length <= cap) return undefined
    const cut = cutText(content, cap)
    const words = wordCount(cut)
    return {
        ...fragment,
        content: cut,
        anchors: anchors.filter(
            (anchor: unknown) =>
                typeof anchor === 'object' &&
                anchor !== null &&
                Number(Reflect.get(anchor, 'location')) < words
        )
    }
}

/** The head of a CBOR item at a place: its major type, its number, and the place after the head. */
function cborHead(data: Uint8Array, at: number): { major: number; value: number; next: number } {
    const head = data[at] ?? 0
    const info = head & 31
    if (info < 24) return { major: head >> 5, value: info, next: at + 1 }
    const width = [1, 2, 4, 8][info - 24]
    if (width === undefined)
        throw new Error('the full-text metadata has a CBOR form that it cannot read')
    let value = 0
    for (let byte = 1; byte <= width; byte += 1) value = value * 256 + (data[at + byte] ?? 0)
    return { major: head >> 5, value, next: at + 1 + width }
}

/** The place after the CBOR item at a place. */
function cborEnd(data: Uint8Array, at: number): number {
    const { major, value, next } = cborHead(data, at)
    if (major === 2 || major === 3) return next + value
    if (major === 4 || major === 5) {
        let end = next
        for (let item = 0; item < value * (major === 5 ? 2 : 1); item += 1) end = cborEnd(data, end)
        return end
    }
    if (major === 6) return cborEnd(data, next)
    return next
}

/** A CBOR text of fewer than 256 bytes. */
function cborText(text: string): Uint8Array {
    const bytes = new TextEncoder().encode(text)
    if (bytes.length > 255) throw new Error('a full-text name is too long')
    const head = bytes.length < 24 ? [0x60 + bytes.length] : [0x78, bytes.length]
    return new Uint8Array([...head, ...bytes])
}

/**
 * The metadata of an index with new names of fragments: `[version, pages, …]`,
 * a page `[fragment, words, group]`. `undefined` when it names none of them.
 */
function renamedMeta(
    meta: Uint8Array,
    names: ReadonlyMap<string, string>
): { data: Uint8Array; renamed: number } | undefined {
    const top = cborHead(meta, 0)
    const pages = cborHead(meta, cborEnd(meta, top.next))
    if (top.major !== 4 || pages.major !== 4) {
        throw new Error('the full-text metadata has another form')
    }
    const parts: Uint8Array[] = []
    let copied = 0
    let renamedPages = 0
    let at = pages.next
    for (let page = 0; page < pages.value; page += 1) {
        const fields = cborHead(meta, at)
        const name = cborHead(meta, fields.next)
        if (fields.major !== 4 || fields.value < 1 || name.major !== 3) {
            throw new Error('the full-text metadata has another form')
        }
        const end = name.next + name.value
        const renamed = names.get(new TextDecoder().decode(meta.subarray(name.next, end)))
        if (renamed !== undefined) {
            parts.push(meta.subarray(copied, fields.next), cborText(renamed))
            copied = end
            renamedPages += 1
        }
        at = fields.next
        for (let field = 0; field < fields.value; field += 1) at = cborEnd(meta, at)
    }
    if (copied === 0) return undefined
    parts.push(meta.subarray(copied))
    const whole = new Uint8Array(parts.reduce((size, part) => size + part.length, 0))
    let place = 0
    for (const part of parts) {
        whole.set(part, place)
        place += part.length
    }
    return { data: whole, renamed: renamedPages }
}

/** The entry file of Pagefind: the hash of the metadata of each language. */
interface PagefindEntry {
    languages: Record<string, { hash: string }>
}

/**
 * Cuts the text of each fragment of the Pagefind index in a folder to the
 * cap, gives each cut fragment and the metadata that names it a new name,
 * and gives the number of fragments and of cut fragments.
 */
export async function capFragments(
    folder: string,
    cap: number = FRAGMENT_TEXT_CAP
): Promise<{ fragments: number; capped: number }> {
    const fragmentFolder = join(folder, 'fragment')
    // An index of no page has no folder of fragments.
    const listed = await readdir(fragmentFolder).catch((error: unknown) => {
        if (error instanceof Error && Reflect.get(error, 'code') === 'ENOENT') return []
        throw error
    })
    const files = listed.filter((file) => file.endsWith('.pf_fragment'))
    const taken = new Set(files.map((file) => file.slice(0, -'.pf_fragment'.length)))
    const names = new Map<string, string>()
    for (let from = 0; from < files.length; from += READS_AT_ONCE) {
        const batch = files.slice(from, from + READS_AT_ONCE)
        const cut = await Promise.all(
            batch.map(async (file) => {
                const bytes = await readFile(join(fragmentFolder, file))
                // A text over the cap needs more bytes than the cap: the trailer of gzip settles the others.
                if (dataSize(bytes) <= SIGNATURE.length + cap) return undefined
                const fragment: unknown = JSON.parse(new TextDecoder().decode(dataOf(bytes, file)))
                const capped = cappedFragment(fragment, cap, file)
                return capped === undefined
                    ? undefined
                    : { file, data: new TextEncoder().encode(JSON.stringify(capped)) }
            })
        )
        // The names in the order of the files, so that a build of the same index writes the same names.
        const writes: Promise<void>[] = []
        for (const fragment of cut) {
            if (fragment === undefined) continue
            const old = fragment.file.slice(0, -'.pf_fragment'.length)
            const prefix = old.slice(0, old.indexOf('_') + 1)
            const hash = hashOf(fragment.data)
            let length = FRAGMENT_HASH
            while (taken.has(`${prefix}${hash.slice(0, length)}`) && length < hash.length)
                length += 1
            const name = `${prefix}${hash.slice(0, length)}`
            if (taken.has(name)) throw new Error('two full-text fragments have one name')
            taken.add(name)
            names.set(old, name)
            writes.push(
                writeFile(join(fragmentFolder, `${name}.pf_fragment`), fileOf(fragment.data)).then(
                    () => rm(join(fragmentFolder, fragment.file))
                )
            )
        }
        await Promise.all(writes)
    }
    if (names.size > 0) {
        const entryFile = join(folder, 'pagefind-entry.json')
        const entry = JSON.parse(await readFile(entryFile, 'utf8')) as PagefindEntry
        let renamed = 0
        for (const language of Object.values(entry.languages)) {
            const metaFile = join(folder, `pagefind.${language.hash}.pf_meta`)
            const meta = renamedMeta(dataOf(await readFile(metaFile), metaFile), names)
            if (meta === undefined) continue
            const prefix = language.hash.slice(0, language.hash.indexOf('_') + 1)
            language.hash = `${prefix}${hashOf(meta.data).slice(0, META_HASH)}`
            await writeFile(join(folder, `pagefind.${language.hash}.pf_meta`), fileOf(meta.data))
            await rm(metaFile)
            renamed += meta.renamed
        }
        // Each cut fragment has a page in the metadata, or Pagefind would load a file that is gone.
        if (renamed !== names.size)
            throw new Error('the full-text metadata does not name every cut fragment')
        await writeFile(entryFile, JSON.stringify(entry))
    }
    return { fragments: files.length, capped: names.size }
}
