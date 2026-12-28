import type { AstroIntegration } from 'astro'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { brotliCompress, constants } from 'node:zlib'
import { BROTLI_COPIES_FOLDER, BROTLI_FOLDERS, brotliCopyOf } from '@dsebastien-website/resolver'

// The Brotli copies (issue 228, R204): after each build, each large file of the
// folders of `BROTLI_FOLDERS` (the data of the graph) gets a copy at quality 11
// under `-/br/`. The Worker gives it to a visitor who accepts Brotli; the host
// itself compresses at a lower quality.

/** The size from which a file gets a copy, in bytes. */
export const COPY_FROM_BYTES = 10_240

const compress = promisify(brotliCompress)

/** Writes the Brotli copies of an output, in place of the ones before. It gives their number. */
export async function writeBrotliCopies(output: string): Promise<number> {
    await rm(join(output, BROTLI_COPIES_FOLDER), { recursive: true, force: true })
    let copies = 0
    for (const folder of BROTLI_FOLDERS) {
        const root = join(output, folder)
        for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
            if (!entry.isFile()) continue
            const file = join(entry.parentPath, entry.name)
            const name = brotliCopyOf(`/${relative(output, file).split(sep).join('/')}`)
            const plain = await readFile(file)
            if (name === undefined || plain.byteLength < COPY_FROM_BYTES) continue
            const copy = await compress(plain, {
                params: { [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY }
            })
            if (copy.byteLength >= plain.byteLength) continue
            await mkdir(dirname(join(output, name)), { recursive: true })
            await writeFile(join(output, name), copy)
            copies += 1
        }
    }
    return copies
}

/** The Astro integration that writes the Brotli copies after each build. */
export function brotliCopies(): AstroIntegration {
    return {
        name: 'brotli-copies',
        hooks: {
            'astro:build:done': async ({ dir, logger }) => {
                const copies = await writeBrotliCopies(fileURLToPath(dir))
                logger.info(`${String(copies)} Brotli copies`)
            }
        }
    }
}
