import { afterEach, describe, expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { brotliDecompressSync } from 'node:zlib'
import { hostedFiles } from '../worker/deployment.ts'
import { COPY_FROM_BYTES, writeBrotliCopies } from './brotli-copies.ts'
import { brotliSize } from './budgets.ts'

// The Brotli copy of the data of the graph, after a build (issue 228).

let folder: string | undefined
afterEach(async () => {
    if (folder !== undefined) {
        await rm(folder, { recursive: true, force: true })
        folder = undefined
    }
})

/** An output of a build with these files. */
async function outputOf(files: Record<string, string | Uint8Array>): Promise<string> {
    folder = await mkdtemp(join(tmpdir(), 'brotli-copies-'))
    for (const [name, content] of Object.entries(files)) {
        await mkdir(dirname(join(folder, name)), { recursive: true })
        await writeFile(join(folder, name), content)
    }
    return folder
}

const DATA = '-/graph/data.json'
const COPY = `-/br/${DATA}.br`
const LARGE = JSON.stringify(Array.from({ length: 4000 }, (_, index) => index * 7))
/** A text of the smallest size that gets a copy, and one of a byte less. */
const [LIMIT, SMALL] = [LARGE.slice(0, COPY_FROM_BYTES), LARGE.slice(1, COPY_FROM_BYTES)]

describe('the Brotli copy of a build', () => {
    test('is written for the data of the graph only, with the bytes of quality 11', async () => {
        const output = await outputOf({
            [DATA]: LARGE,
            '_astro/site.abc.css': LARGE,
            '-/search/titles.json': LARGE,
            '-/folders/data.json': LARGE,
            '-/note/a.html': LARGE
        })
        expect(await hostedFiles(output)).toBe(5)
        expect(await writeBrotliCopies(output)).toBe(1)
        const copy = await readFile(join(output, COPY))
        expect(brotliDecompressSync(copy).toString()).toBe(LARGE)
        expect(copy.byteLength).toBe(brotliSize(new TextEncoder().encode(LARGE)))
        expect(await readFile(join(output, DATA), 'utf8')).toBe(LARGE)
        // The copy counts in the files of the deployment, and it is the only new file.
        expect(await hostedFiles(output)).toBe(6)
    })

    test.each([
        ['a file of 10 KB', LIMIT, 1],
        ['a smaller file', SMALL, 0],
        ['a file that Brotli does not make smaller', randomBytes(COPY_FROM_BYTES), 0]
    ])('for %s: the number of copies', async (_case, content, copies) => {
        expect(await writeBrotliCopies(await outputOf({ [DATA]: content }))).toBe(copies)
    })

    test('takes the place of the ones before, with the same bytes for the same file', async () => {
        const output = await outputOf({ [DATA]: LARGE, '-/br/-/graph/old.json.br': 'old' })
        await writeBrotliCopies(output)
        const first = await readFile(join(output, COPY))
        expect(await readdir(dirname(join(output, COPY)))).toEqual(['data.json.br'])
        await writeBrotliCopies(output)
        expect(await readFile(join(output, COPY))).toEqual(first)
    })
})
