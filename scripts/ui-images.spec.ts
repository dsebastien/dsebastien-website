import { afterAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { SCRIPT } from './ui-container.ts'
import { pixelsOf, samePixels, smallerImages, smallerPng, UI_IMAGES } from './ui-images.ts'

// The reference images of the UI tests get smaller with no change of their
// pixels (issue 139, R119).

const WIDTH = 48
const HEIGHT = 32

/** RGBA bytes of a picture with text-like noise; `alpha` gives the alpha of each pixel. */
function picture(alpha: (index: number) => number): Buffer {
    const rgba = Buffer.alloc(WIDTH * HEIGHT * 4)
    for (let index = 0; index < WIDTH * HEIGHT; index += 1) {
        const ink = (index * 7919) % 13 < 4
        rgba[index * 4] = ink ? (index * 31) % 256 : 250
        rgba[index * 4 + 1] = ink ? (index * 17) % 256 : 248
        rgba[index * 4 + 2] = ink ? (index * 11) % 256 : 245
        rgba[index * 4 + 3] = alpha(index)
    }
    return rgba
}

/** A PNG file of RGBA bytes with no compression, as large as a PNG file gets. */
async function largePng(rgba: Buffer, width = WIDTH, height = HEIGHT): Promise<Buffer> {
    return await sharp(rgba, { raw: { width, height, channels: 4 } })
        .png({ compressionLevel: 0, adaptiveFiltering: false, palette: false })
        .toBuffer()
}

const folders: string[] = []
afterAll(async () => {
    await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })))
})

describe('smaller reference images', () => {
    test('drop the alpha channel of an opaque image and keep its pixels', async () => {
        const rgba = picture(() => 255)
        const png = await largePng(rgba)
        expect((await sharp(png).metadata()).hasAlpha).toBe(true)
        const smaller = await smallerPng(png)
        expect(smaller.length).toBeLessThan(png.length)
        expect((await sharp(smaller).metadata()).hasAlpha).toBe(false)
        const pixels = await pixelsOf(smaller)
        expect([pixels.width, pixels.height]).toEqual([WIDTH, HEIGHT])
        // RGB with an alpha of 255 is the RGBA of the original.
        expect(pixels.rgba.equals(rgba)).toBe(true)
    })

    test('keep the alpha channel of an image with real transparency', async () => {
        const rgba = picture((index) => (index % 5 === 0 ? 128 : 255))
        const png = await largePng(rgba)
        const smaller = await smallerPng(png)
        expect(smaller.length).toBeLessThan(png.length)
        expect((await sharp(smaller).metadata()).hasAlpha).toBe(true)
        expect((await pixelsOf(smaller)).rgba.equals(rgba)).toBe(true)
    })

    test('keep the pixels of a reference image of the repository', async () => {
        const file = (await readdir(UI_IMAGES, { recursive: true })).find((name) =>
            name.endsWith('.png')
        )
        expect(file).toBeDefined()
        const reference = await readFile(join(UI_IMAGES, file ?? ''))
        // The image as a browser writes it: RGBA, little compression.
        const { width, height, rgba } = await pixelsOf(reference)
        const png = await largePng(rgba, width, height)
        const smaller = await smallerPng(png)
        expect(smaller.length).toBeLessThan(png.length)
        expect(await samePixels(smaller, reference)).toBe(true)
        expect((await pixelsOf(smaller)).rgba.equals(rgba)).toBe(true)
    })

    test('read gray pixels as RGB with an alpha of 255', async () => {
        const gray = Buffer.from([0, 64, 128, 255, 12, 200])
        const png = await sharp(gray, { raw: { width: 3, height: 2, channels: 1 } })
            .png()
            .toBuffer()
        const { rgba } = await pixelsOf(png)
        expect([...rgba]).toEqual([...gray].flatMap((value) => [value, value, value, 255]))
    })

    // A reference image that a step of issue 139 did not make smaller fails here.
    test('find the reference images of the repository as small as they get', async () => {
        const files = (await readdir(UI_IMAGES, { recursive: true }))
            .filter((name) => name.endsWith('.png'))
            .map((name) => join(UI_IMAGES, name))
        expect(files.length).toBeGreaterThan(0)
        const larger: string[] = []
        for (let start = 0; start < files.length; start += 8) {
            await Promise.all(
                files.slice(start, start + 8).map(async (file) => {
                    const png = await readFile(file)
                    if ((await smallerPng(png)) !== png) larger.push(file)
                })
            )
        }
        expect(larger).toEqual([])
    }, 120_000)

    test('see a change of one pixel', async () => {
        const rgba = picture(() => 255)
        const other = Buffer.from(rgba)
        other[100] = (other[100] ?? 0) ^ 1
        expect(await samePixels(await largePng(rgba), await largePng(other))).toBe(false)
        expect(await samePixels(await largePng(rgba), await largePng(rgba))).toBe(true)
    })

    test('change nothing at a second run', async () => {
        const smaller = await smallerPng(await largePng(picture(() => 255)))
        expect(await smallerPng(smaller)).toBe(smaller)
    })

    test('run in the container after a run that writes reference images', async () => {
        const run = SCRIPT.indexOf('bun run ui "$@"')
        const smaller = SCRIPT.indexOf('bun run ui:images')
        expect(run).toBeGreaterThanOrEqual(0)
        expect(smaller).toBeGreaterThan(run)
        expect(smaller).toBeLessThan(SCRIPT.indexOf('cp -r apps/site/ui/__screenshots__'))
        // Only after a run that writes them, in each form of the option.
        const guard = /case " \$\* " in\n(.*)\) bun run ui:images ;;\nesac/u.exec(SCRIPT)?.[1]
        expect(guard).toBe('    *" -u "* | *" --update-snapshots "* | *" --update-snapshots="*')
        const packages: unknown = await Bun.file(new URL('../package.json', import.meta.url)).json()
        const scripts: unknown =
            typeof packages === 'object' && packages !== null
                ? Reflect.get(packages, 'scripts')
                : undefined
        expect(typeof scripts === 'object' && scripts !== null).toBe(true)
        expect(Reflect.get(scripts ?? {}, 'ui:images')).toBe('bun scripts/ui-images.ts')
    })

    test('make each PNG file of a folder and of its folders smaller', async () => {
        const folder = await mkdtemp(join(tmpdir(), 'ui-images-'))
        folders.push(folder)
        await mkdir(join(folder, 'webkit-phone'))
        const png = await largePng(picture(() => 255))
        await writeFile(join(folder, 'a.png'), png)
        await writeFile(join(folder, 'webkit-phone', 'b.png'), png)
        await writeFile(join(folder, 'notes.txt'), 'not an image')
        const sizes = await smallerImages(folder)
        expect(sizes.count).toBe(2)
        expect(sizes.before).toBe(png.length * 2)
        expect(sizes.after).toBeLessThan(sizes.before)
        const b = await readFile(join(folder, 'webkit-phone', 'b.png'))
        expect(b.length).toBeLessThan(png.length)
        expect(await samePixels(b, png)).toBe(true)
        expect(await readFile(join(folder, 'notes.txt'), 'utf8')).toBe('not an image')
        expect(await smallerImages(folder)).toEqual({
            count: 2,
            before: sizes.after,
            after: sizes.after
        })
    })
})
