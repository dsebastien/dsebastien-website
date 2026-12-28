import { afterEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { brotliDecompressSync } from 'node:zlib'
import { BROTLI_FOLDERS } from '@dsebastien-website/resolver'
import { hostedFiles } from '../worker/deployment.ts'
import { COPY_FROM_BYTES, writeBrotliCopies } from './brotli-copies.ts'
import { brotliSize } from './budgets.ts'
import { SOUNDS_FOLDER } from './music/sounds.ts'

// The Brotli copies of the large shared text files, after a build (issue 228).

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

/** The names of the copies of an output, in order. */
async function copiesOf(output: string): Promise<string[]> {
    const root = join(output, '-', 'br')
    const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch(() => [])
    return entries
        .filter((entry) => entry.isFile())
        .map((entry) =>
            join(entry.parentPath, entry.name)
                .slice(root.length + 1)
                .replaceAll('\\', '/')
        )
        .sort()
}

/** An invented text of a number of bytes. */
function text(bytes: number): string {
    return Array.from({ length: bytes }, (_, index) => `line ${String(index * 7)};\n`)
        .join('')
        .slice(0, bytes)
}

/** Bytes that no compression makes smaller, the same at each run. */
function noise(bytes: number): Uint8Array {
    const blocks = Array.from({ length: Math.ceil(bytes / 32) }, (_, index) =>
        createHash('sha256').update(String(index)).digest()
    )
    return new Uint8Array(Buffer.concat(blocks).subarray(0, bytes))
}

const LARGE = text(COPY_FROM_BYTES)
const ON = { '_astro': true, '-/search': true, '-/graph': true, '-/folders': true }

/** One large file of each kind. */
const KINDS = {
    '_astro/site.abc.css': LARGE,
    '-/search/titles/6f6e.1a2b3c4d.json': LARGE,
    '-/graph/data.json': LARGE,
    '-/folders/12.json': LARGE
}

describe('the Brotli copies of a build', () => {
    test('are written for the text files of 10 KB or more of the shared folders only', async () => {
        const output = await outputOf({
            ...KINDS,
            '_astro/icon.abc.svg': LARGE,
            '_astro/page.abc.js': LARGE,
            '_astro/small.abc.js': text(COPY_FROM_BYTES - 1),
            '_astro/noise.abc.js': noise(COPY_FROM_BYTES),
            '_astro/font.abc.woff2': LARGE,
            [`${SOUNDS_FOLDER}/report.json`]: LARGE,
            '-/search/pagefind/fragment/en_1a2b3c4.pf_fragment': LARGE,
            '-/link-previews/a.svg': LARGE,
            '-/note/a.html': LARGE,
            '-/md/a.md': LARGE,
            '-/resolver-map.json': LARGE
        })
        expect(COPY_FROM_BYTES).toBe(10_240)
        const report = await writeBrotliCopies(output, ON)
        const copies = await copiesOf(output)
        expect(copies).toEqual([
            '-/folders/12.json.br',
            '-/graph/data.json.br',
            '-/search/titles/6f6e.1a2b3c4d.json.br',
            '_astro/icon.abc.svg.br',
            '_astro/page.abc.js.br',
            '_astro/site.abc.css.br'
        ])
        expect(report.copies).toBe(6)
    })

    test('hold the bytes of the budgets, and give the file back', async () => {
        const output = await outputOf({ '_astro/site.abc.css': LARGE })
        const report = await writeBrotliCopies(output, ON)
        const copy = await readFile(join(output, '-/br/_astro/site.abc.css.br'))
        expect(brotliDecompressSync(copy).toString()).toBe(LARGE)
        const size = brotliSize(new TextEncoder().encode(LARGE))
        expect(copy.byteLength).toBe(size)
        expect(report).toEqual({ copies: 1, plainBytes: COPY_FROM_BYTES, copyBytes: size })
        // The plain file stays for the clients that do not accept Brotli.
        expect(await readFile(join(output, '_astro/site.abc.css'), 'utf8')).toBe(LARGE)
    })

    test.each(Object.keys(BROTLI_FOLDERS))(
        'are not written for %s when it is off',
        async (kind) => {
            const output = await outputOf(KINDS)
            await writeBrotliCopies(output, { ...ON, [kind]: false })
            const copies = await copiesOf(output)
            expect(copies).toHaveLength(3)
            expect(copies.filter((name) => name.startsWith(`${kind}/`))).toEqual([])
        }
    )

    test('count in the files of the deployment', async () => {
        const output = await outputOf({ ...KINDS, 'index.html': 'home' })
        expect(await hostedFiles(output)).toBe(5)
        await writeBrotliCopies(output, ON)
        expect(await hostedFiles(output)).toBe(9)
    })

    test('take the place of the ones before, with the same bytes for the same files', async () => {
        const output = await outputOf({ ...KINDS, '-/br/_astro/old.abc.js.br': 'old' })
        await writeBrotliCopies(output, ON)
        const read = async (): Promise<string[]> =>
            await Promise.all(
                (await copiesOf(output)).map(
                    async (name) =>
                        `${name} ${(await readFile(join(output, '-/br', name))).toString('hex')}`
                )
            )
        const first = await read()
        expect(first).toHaveLength(4)
        await writeBrotliCopies(output, ON)
        expect(await read()).toEqual(first)
    })

    test('are none for an output with no shared folder', async () => {
        const output = await outputOf({ 'index.html': 'home' })
        expect((await writeBrotliCopies(output, ON)).copies).toBe(0)
        expect(await hostedFiles(output)).toBe(1)
    })
})
