import type { AstroIntegration } from 'astro'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { brotliCompress, constants } from 'node:zlib'
import { BROTLI_COPIES_FOLDER, BROTLI_FOLDERS, brotliCopyOf } from '@dsebastien-website/resolver'
import { SOUNDS_FOLDER } from './music/sounds.ts'

// The Brotli copies of the large shared text files (issue 228, R204): after
// each build, each style sheet, script, search file, graph file and folder
// file of 10 KB or more gets a copy at quality 11 under `-/br/`, when it is
// smaller. The Worker gives the copy to a visitor who accepts Brotli; the host
// itself compresses at a lower quality. `BROTLI_FOLDERS` of the resolver
// package switches each kind of files on and off. The pages and the Markdown
// get no copy: a second file for each does not fit under the limit of the host.

/** The size from which a file gets a copy, in bytes. */
export const COPY_FROM_BYTES = 10_240

/** The files that are compressed at once: the threads of the pool of Node, and few files in memory. */
const CONCURRENCY = 4

const compress = promisify(brotliCompress)

/** What a build wrote. */
export interface BrotliCopies {
    readonly copies: number
    /** The bytes of the files that have a copy, and the bytes of the copies. */
    readonly plainBytes: number
    readonly copyBytes: number
}

/** The files of an output that can have a copy, by the paths of their URLs. */
async function candidates(
    output: string,
    folders: Readonly<Record<string, boolean>>
): Promise<{ file: string; copy: string }[]> {
    const found: { file: string; copy: string }[] = []
    for (const folder of Object.keys(folders)) {
        const entries = await readdir(join(output, folder), {
            recursive: true,
            withFileTypes: true
        }).catch(() => [])
        for (const entry of entries) {
            const file = join(entry.parentPath, entry.name)
            const path = `/${relative(output, file).split(sep).join('/')}`
            const copy = brotliCopyOf(path, folders)
            // The host gives the folder of the sounds without the Worker.
            if (copy !== undefined && entry.isFile() && !path.startsWith(`/${SOUNDS_FOLDER}/`)) {
                found.push({ file, copy: join(output, copy) })
            }
        }
    }
    return found
}

/** Writes the Brotli copies of an output, in place of the ones before. */
export async function writeBrotliCopies(
    output: string,
    folders: Readonly<Record<string, boolean>> = BROTLI_FOLDERS
): Promise<BrotliCopies> {
    await rm(join(output, BROTLI_COPIES_FOLDER), { recursive: true, force: true })
    const waiting = await candidates(output, folders)
    let copies = 0
    let plainBytes = 0
    let copyBytes = 0
    async function work(): Promise<void> {
        for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
            if ((await stat(next.file)).size < COPY_FROM_BYTES) continue
            const plain = await readFile(next.file)
            const copy = await compress(plain, {
                params: { [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY }
            })
            if (copy.byteLength >= plain.byteLength) continue
            await mkdir(dirname(next.copy), { recursive: true })
            await writeFile(next.copy, copy)
            copies += 1
            plainBytes += plain.byteLength
            copyBytes += copy.byteLength
        }
    }
    await Promise.all(Array.from({ length: CONCURRENCY }, work))
    return { copies, plainBytes, copyBytes }
}

/** The Astro integration that writes the Brotli copies after each build. */
export function brotliCopies(): AstroIntegration {
    return {
        name: 'brotli-copies',
        hooks: {
            'astro:build:done': async ({ dir, logger }) => {
                const { copies, plainBytes, copyBytes } = await writeBrotliCopies(
                    fileURLToPath(dir)
                )
                logger.info(
                    `${String(copies)} Brotli copies: ${String(plainBytes)} bytes become ${String(copyBytes)}`
                )
            }
        }
    }
}
