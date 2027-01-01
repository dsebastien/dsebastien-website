import {
    copyFile,
    lstat,
    mkdir,
    readdir,
    readFile,
    rm,
    symlink,
    unlink,
    writeFile
} from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { pseudoFrenchCanvas, pseudoFrenchNote } from '../apps/site/src/part/pseudo-french.ts'

// The content store of the French part (prototype of issue 309): a folder with
// the same manifest as a copy of the content store, and its notes and canvases
// in pseudo-French. It reads published text only, writes only into `--to`, and
// reaches no host. The same store and the same salt give the same bytes.
//
//     bun scripts/part-store.ts --from <copy of the content store> --to <folder> [--salt <text>]

const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
        from: { type: 'string' },
        to: { type: 'string' },
        salt: { type: 'string', default: '' }
    },
    strict: true
})
if (values.from === undefined || values.to === undefined) {
    throw new Error('--from <folder> and --to <folder> are required')
}
const from = resolve(values.from)
const to = resolve(values.to)
if (to === from || from.startsWith(to)) throw new Error('--to must be a folder of its own')
const started = performance.now()

/** The first folder of a name decides what happens to the file. */
const FOLDERS = ['notes', 'canvases']
const FILES = ['configuration.json', 'home.json', 'redirects.json', 'renames.json', 'stats.json']

const names: string[] = []
for (const folder of FOLDERS) {
    const entries = await readdir(join(from, folder), { recursive: true, withFileTypes: true })
    for (const entry of entries) {
        if (entry.isFile()) {
            names.push(join(entry.parentPath, entry.name).slice(from.length + 1))
        }
    }
}
// The manifest of a store made before is a link to the real one: the link goes first, alone, so
// that no removal of a folder ever goes through it.
const link = join(to, 'manifest')
const linked = await lstat(link).catch(() => undefined)
if (linked !== undefined) {
    if (!linked.isSymbolicLink()) throw new Error(`${link} is not a link: this is no part store`)
    await unlink(link)
}
await rm(to, { recursive: true, force: true })
const folders = new Set(names.map((name) => dirname(join(to, name))))
for (const folder of folders) await mkdir(folder, { recursive: true })

// The build only reads the manifest: a link in place of a copy of every entry.
await symlink(join(from, 'manifest'), link, 'junction')

/** The type of a note at the end of its file name, such as ` (Book)`: a label, not a title. */
const TYPE = / \([^()]*\)$/u

let before = 0
let after = 0
let at = 0
const work = async (): Promise<void> => {
    while (at < names.length) {
        const name = names[at] ?? ''
        at += 1
        const source = join(from, name)
        const kind = name.split(/[\\/]/u)[0]
        const text = await readFile(source, 'utf8')
        const title = (name.split(/[\\/]/u).at(-1) ?? name).replace(/\.md$/u, '').replace(TYPE, '')
        const next =
            kind === 'canvases'
                ? pseudoFrenchCanvas(text, values.salt)
                : pseudoFrenchNote(text, title, values.salt)
        before += Buffer.byteLength(text)
        after += Buffer.byteLength(next)
        await writeFile(join(to, name), next)
    }
}
await Promise.all(Array.from({ length: 16 }, work))
for (const file of FILES) {
    await copyFile(join(from, file), join(to, file)).catch((error: unknown) => {
        // A content store can lack a file that the build can do without.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    })
}
process.stdout.write(
    `part store: ${String(names.length)} files, text ${(before / 1e6).toFixed(1)} MB -> ${(after / 1e6).toFixed(1)} MB (${(((after - before) / before) * 100).toFixed(1)} percent more) in ${((performance.now() - started) / 1000).toFixed(1)} s\n`
)
