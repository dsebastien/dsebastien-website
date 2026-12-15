import { afterAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import sharp from 'sharp'
import { SCRIPT } from './ui-container.ts'
import {
    imagesOfCommit,
    mergedParts,
    pixelsOf,
    samePixels,
    smallerImages,
    smallerPng,
    UI_IMAGES
} from './ui-images.ts'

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

// The job `ui` runs in four parts (R160): each part that fails keeps the whole
// folder of the images, with the new images of its own tests that failed.
// `bun run ui:accept` merges them.
describe('the reference images of the parts of a run', () => {
    /** A PNG file whose pixel `mark` differs from the plain picture. */
    async function drawn(mark: number): Promise<Buffer> {
        const rgba = picture(() => 255)
        rgba[mark * 4] = (rgba[mark * 4] ?? 0) ^ 0x40
        return await largePng(rgba)
    }

    /** A new folder with these files (paths with `/`). */
    async function folderOf(files: Record<string, Uint8Array | string>): Promise<string> {
        const folder = await mkdtemp(join(tmpdir(), 'ui-parts-'))
        folders.push(folder)
        for (const [path, content] of Object.entries(files)) {
            const file = join(folder, ...path.split('/'))
            await mkdir(join(file, '..'), { recursive: true })
            await writeFile(file, content)
        }
        return folder
    }

    /** The files of a folder, by path with `/`. */
    async function filesOf(folder: string): Promise<Map<string, Buffer>> {
        const files = new Map<string, Buffer>()
        for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
            if (!entry.isFile()) continue
            const file = join(entry.parentPath, entry.name)
            const path = relative(folder, file).split(sep).join('/')
            files.set(path, await readFile(file))
        }
        return files
    }

    async function emptyFolder(): Promise<string> {
        const folder = await mkdtemp(join(tmpdir(), 'ui-merged-'))
        folders.push(folder)
        return folder
    }

    /** Runs git in a folder; it throws when git fails. */
    function git(folder: string, ...args: string[]): string {
        const result = Bun.spawnSync(
            [
                'git',
                '-c',
                'user.name=Test',
                '-c',
                'user.email=test@example.invalid',
                '-c',
                'commit.gpgsign=false',
                ...args
            ],
            { cwd: folder, stdout: 'pipe', stderr: 'pipe' }
        )
        if (result.exitCode !== 0)
            throw new Error(`git ${args.join(' ')}: ${result.stderr.toString()}`)
        return result.stdout.toString().trim()
    }

    // The tree may already hold accepted images (a second accept, or a run of
    // another commit): the images of the commit that the run tested are the base.
    test('take the base from the commit of the run, so a second merge gives the same result', async () => {
        const [plain, first, second] = [await drawn(1), await drawn(2), await drawn(3)]
        const images = 'apps/site/ui/__screenshots__'
        const repository = await folderOf({
            [`${images}/a/one.png`]: plain,
            [`${images}/b/two.png`]: plain,
            'README.md': 'not an image'
        })
        git(repository, 'init', '-q')
        git(repository, 'add', '-A')
        git(repository, 'commit', '-q', '-m', 'images')
        const commit = git(repository, 'rev-parse', 'HEAD')
        const parts = [
            await folderOf({ 'a/one.png': first, 'b/two.png': plain }),
            await folderOf({ 'a/one.png': plain, 'b/two.png': second })
        ]
        const results: Map<string, Buffer>[] = []
        for (let round = 0; round < 2; round += 1) {
            const base = await emptyFolder()
            expect(await imagesOfCommit(repository, commit, base)).toBe(2)
            const into = await emptyFolder()
            await mergedParts(parts, base, into)
            const merged = await filesOf(into)
            results.push(merged)
            // The accept writes the merged images into the tree.
            for (const [path, content] of merged) {
                await writeFile(join(repository, ...images.split('/'), ...path.split('/')), content)
            }
        }
        const [once, twice] = results
        const sorted = (files: Map<string, Buffer> | undefined): [string, Buffer][] =>
            [...(files?.entries() ?? [])].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        expect(once?.get('a/one.png')?.equals(first)).toBe(true)
        expect(once?.get('b/two.png')?.equals(second)).toBe(true)
        expect(sorted(twice)).toEqual(sorted(once))
    })

    test('refuse a commit that is not in the clone', async () => {
        const repository = await folderOf({ 'README.md': 'nothing' })
        git(repository, 'init', '-q')
        git(repository, 'add', '-A')
        git(repository, 'commit', '-q', '-m', 'start')
        const refusal: unknown = await imagesOfCommit(
            repository,
            '0123456789abcdef0123456789abcdef01234567',
            await emptyFolder()
        ).then(
            () => undefined,
            (error: unknown) => error
        )
        expect(String(refusal)).toContain('0123456')
    })

    test('take the one part as it is, also the run of one artifact before R160', async () => {
        const [old, nearly] = [await drawn(1), await drawn(2)]
        const tree = await folderOf({ 'chromium-phone/home.png': old })
        const part = await folderOf({
            'chromium-phone/home.png': nearly,
            'webkit-phone/home.png': old
        })
        const into = await emptyFolder()
        expect(await mergedParts([part], tree, into)).toEqual({
            count: 2,
            bytes: nearly.length + old.length
        })
        const merged = await filesOf(into)
        expect([...merged.keys()].sort()).toEqual([
            'chromium-phone/home.png',
            'webkit-phone/home.png'
        ])
        expect(merged.get('chromium-phone/home.png')?.equals(nearly)).toBe(true)
    })

    test('take each new image from the part that drew it', async () => {
        const [plain, first, second] = [await drawn(1), await drawn(2), await drawn(3)]
        const tree = await folderOf({
            'a/one.png': plain,
            'b/two.png': plain,
            'c/three.png': plain
        })
        const parts = [
            await folderOf({ 'a/one.png': first, 'b/two.png': plain, 'c/three.png': plain }),
            await folderOf({ 'a/one.png': plain, 'b/two.png': second, 'c/three.png': plain }),
            // An image with no reference image yet: only its part has it.
            await folderOf({
                'a/one.png': plain,
                'b/two.png': plain,
                'c/three.png': plain,
                'd/four.png': first
            })
        ]
        const into = await emptyFolder()
        expect((await mergedParts(parts, tree, into)).count).toBe(4)
        const merged = await filesOf(into)
        expect(merged.get('a/one.png')?.equals(first)).toBe(true)
        expect(merged.get('b/two.png')?.equals(second)).toBe(true)
        expect(merged.get('c/three.png')?.equals(plain)).toBe(true)
        expect(merged.get('d/four.png')?.equals(first)).toBe(true)
    })

    test('leave out an image of the tree that no part has, as the copy of one artifact did', async () => {
        const plain = await drawn(1)
        const tree = await folderOf({ 'a/one.png': plain, 'a/gone.png': plain })
        const into = await emptyFolder()
        await mergedParts([await folderOf({ 'a/one.png': plain })], tree, into)
        expect([...(await filesOf(into)).keys()]).toEqual(['a/one.png'])
    })

    test('see the same pixels in other bytes as the same image', async () => {
        const [plain, first] = [await drawn(1), await drawn(2)]
        const smaller = await smallerPng(plain)
        expect(smaller.length).toBeLessThan(plain.length)
        const tree = await folderOf({ 'a/one.png': smaller })
        const parts = [
            await folderOf({ 'a/one.png': first }),
            await folderOf({ 'a/one.png': plain })
        ]
        const into = await emptyFolder()
        await mergedParts(parts, tree, into)
        expect((await filesOf(into)).get('a/one.png')?.equals(first)).toBe(true)
    })

    test('refuse two parts that drew two other images of one file', async () => {
        const [plain, first, second] = [await drawn(1), await drawn(2), await drawn(3)]
        const tree = await folderOf({ 'a/one.png': plain })
        const parts = [
            await folderOf({ 'a/one.png': first }),
            await folderOf({ 'a/one.png': second })
        ]
        const into = await emptyFolder()
        const refusal: unknown = await mergedParts(parts, tree, into).then(
            () => undefined,
            (error: unknown) => error
        )
        expect(refusal).toBeInstanceOf(Error)
        expect(String(refusal)).toContain('a/one.png')
    })
})
