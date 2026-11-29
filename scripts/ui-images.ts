import { availableParallelism } from 'node:os'
import { readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { losslessCompressPng } from '@napi-rs/image'
import sharp from 'sharp'

// Makes the reference images of the UI tests smaller with no change of their
// pixels (issue 139, R119). oxipng (through `@napi-rs/image`, a prebuilt
// binary for each system) drops a channel that an image does not need (the
// alpha channel of an opaque image), tries the filters of PNG and compresses
// again, with no loss. The step that writes or accepts images runs it:
// `bun run ui:docker --update-snapshots`, `bun run ui:accept` and the job
// `ui` of CI, before it keeps the new images.
//
//     bun run ui:images [<folder>]     (default: apps/site/ui/__screenshots__)
//
// Each new file is decoded again and compared with the old one, pixel by
// pixel (RGBA): a file whose pixels differ stops the command and stays as it
// was. A file that would not get smaller stays as it was, so a second run
// changes nothing.

const ROOT = fileURLToPath(new URL('..', import.meta.url))

/** The folder of the reference images of the UI tests. */
export const UI_IMAGES = join(ROOT, 'apps', 'site', 'ui', '__screenshots__')

/**
 * The pixels of a PNG file: its size and its RGBA bytes, 8 bits per channel.
 * They are the decoded samples, with any ICC profile ignored and no change of
 * color space, as Playwright compares them; gray becomes RGB, a missing alpha
 * channel 255.
 */
export async function pixelsOf(
    png: Uint8Array
): Promise<{ width: number; height: number; rgba: Buffer }> {
    const image = sharp(png, { ignoreIcc: true })
    const { depth } = await image.metadata()
    if (depth !== 'uchar') {
        throw new Error(`a PNG file has samples of type ${depth}, not 8 bits`)
    }
    const { data, info } = await image.raw().toBuffer({ resolveWithObject: true })
    const { width, height, channels } = info
    if (channels === 4) return { width, height, rgba: data }
    const rgba = Buffer.alloc(width * height * 4)
    for (let pixel = 0; pixel < width * height; pixel += 1) {
        const at = pixel * channels
        const gray = channels <= 2
        rgba[pixel * 4] = data[at] ?? 0
        rgba[pixel * 4 + 1] = data[gray ? at : at + 1] ?? 0
        rgba[pixel * 4 + 2] = data[gray ? at : at + 2] ?? 0
        rgba[pixel * 4 + 3] = channels === 2 ? (data[at + 1] ?? 0) : 255
    }
    return { width, height, rgba }
}

/** True when two PNG files hold the same pixels. */
export async function samePixels(a: Uint8Array, b: Uint8Array): Promise<boolean> {
    const [first, second] = await Promise.all([pixelsOf(a), pixelsOf(b)])
    return (
        first.width === second.width &&
        first.height === second.height &&
        first.rgba.equals(second.rgba)
    )
}

/** The smaller form of a PNG file with the same pixels, or the file itself. */
export async function smallerPng(png: Uint8Array): Promise<Uint8Array> {
    const smaller = await losslessCompressPng(png, { strip: true })
    if (smaller.length >= png.length) return png
    if (!(await samePixels(png, smaller))) {
        throw new Error('the smaller PNG file has other pixels')
    }
    return smaller
}

/** Makes each PNG file of a folder (and of its folders) smaller; gives the sizes before and after. */
export async function smallerImages(
    folder: string
): Promise<{ count: number; before: number; after: number }> {
    const files = (await readdir(folder, { recursive: true }))
        .filter((file) => file.endsWith('.png'))
        .map((file) => join(folder, file))
    let before = 0
    let after = 0
    const width = Math.max(1, availableParallelism())
    for (let start = 0; start < files.length; start += width) {
        await Promise.all(
            files.slice(start, start + width).map(async (file) => {
                const png = await readFile(file)
                let smaller: Uint8Array
                try {
                    smaller = await smallerPng(png)
                } catch (error) {
                    throw new Error(`${file}: ${String(error)}`, { cause: error })
                }
                if (smaller !== png) {
                    // A temporary file, then a rename: a stop in the middle of a
                    // write never leaves a cut image in place of a good one.
                    const temporary = `${file}.${String(process.pid)}.tmp`
                    try {
                        await writeFile(temporary, smaller)
                        await rename(temporary, file)
                    } finally {
                        await rm(temporary, { force: true })
                    }
                }
                // The size first: `after += await …` would read `after` before the wait.
                const size = (await stat(file)).size
                before += png.length
                after += size
            })
        )
    }
    return { count: files.length, before, after }
}

/** A size in megabytes, for the messages. */
export function megabytes(bytes: number): string {
    return `${(bytes / 1_000_000).toFixed(1)} MB`
}

if (import.meta.main) {
    const folder = Bun.argv[2] ?? UI_IMAGES
    const { count, before, after } = await smallerImages(folder)
    console.error(
        `${String(count)} PNG files: ${megabytes(before)} before, ${megabytes(after)} after, the same pixels.`
    )
}
