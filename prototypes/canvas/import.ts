// Copies the canvases of one folder of a vault, and what their cards show,
// into `.content/real/` (ignored by git), so that the author can judge the
// prototype of issue 82 on his own files. It only reads the vault and the
// copy of the content store.
//
//     bun prototypes/canvas/import.ts <vault> <folder of the canvases, in the vault> \
//         <copy of the content store> <site of the notes>
//
// What is published is what the content store holds:
//
// - A file card of a note shows the note only when the manifest has it as
//   published; its text is the cleaned note of the store.
// - A file card of an image or of another file is an attachment of the
//   canvas, as a file that a note links to is an attachment of the note (R45):
//   the canvas would be published with it, so it is copied, unless it is in a
//   folder of the deny list or it is a note in another letter case.
// - A file that a text card or a note of a card embeds is copied only when a
//   published note of the store lists it as an attachment.
//
// Every other card shows as a note that is not published: nothing of it is
// copied.

import { mkdir, readdir, rm, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { LinkIndex, linksOf } from '../../apps/plugin/src/publishing/links.ts'
import { readCanvas } from './canvas.ts'
import { EXTRA_FOLDER } from './extra.ts'

/** The largest file that is copied, in bytes. */
const FILE_LIMIT = 25 * 1024 * 1024

const [first, second, third, fourth] = process.argv.slice(2)
if (first === undefined || second === undefined || third === undefined || fourth === undefined) {
    throw new Error(
        'usage: import.ts <vault> <folder of the canvases> <content store> <site of the notes>'
    )
}
const vault: string = first
const folder: string = second
const store: string = third
const notesSite: string = fourth

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** True for a vault path that stays inside its folder. */
function isVaultPath(path: string): boolean {
    return (
        path !== '' &&
        !path.startsWith('/') &&
        !path.includes('\\') &&
        !path.includes(':') &&
        path.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
    )
}

// The manifest: the published notes, and the files that they list.
const published = new Set<string>()
const attachmentsOf = new Map<string, string[]>()
const attachments = new Set<string>()
for (const name of await readdir(join(store, 'manifest'))) {
    const entry: unknown = await Bun.file(join(store, 'manifest', name)).json()
    if (!isRecord(entry) || entry['state'] !== 'published' || typeof entry['path'] !== 'string') {
        continue
    }
    published.add(entry['path'])
    const listed = Array.isArray(entry['attachments']) ? entry['attachments'] : []
    const paths = listed.flatMap((item: unknown) =>
        isRecord(item) && typeof item['path'] === 'string' ? [item['path']] : []
    )
    attachmentsOf.set(entry['path'], paths)
    for (const path of paths) attachments.add(path)
}
const configuration: unknown = await Bun.file(join(store, 'configuration.json')).json()
const denyList =
    isRecord(configuration) && Array.isArray(configuration['denyList'])
        ? configuration['denyList'].filter((each): each is string => typeof each === 'string')
        : []
const denied = (path: string): boolean => denyList.some((each) => path.startsWith(`${each}/`))

// The canvases of the folder itself: no folder below it, no hidden name.
const canvases = (await readdir(join(vault, folder), { withFileTypes: true }))
    .filter(
        (entry) => entry.isFile() && !entry.name.startsWith('.') && entry.name.endsWith('.canvas')
    )
    .map((entry) => `${folder}/${entry.name}`)
    .sort()
const canvasSet = new Set(canvases)

await rm(EXTRA_FOLDER, { recursive: true, force: true })
const counts = { canvases: 0, notes: 0, files: 0, withheld: 0, skipped: 0 }
const copied = new Set<string>()

/** Copies one file into a folder of the output, at its vault path. One time each. */
async function copy(
    from: string,
    kind: 'canvases' | 'notes' | 'files',
    path: string
): Promise<boolean> {
    const to = resolve(EXTRA_FOLDER, kind, path)
    if (!isVaultPath(path) || !to.startsWith(resolve(EXTRA_FOLDER))) return false
    if (copied.has(to)) return true
    const source = Bun.file(join(from, path))
    if (!(await source.exists()) || (await stat(join(from, path))).size > FILE_LIMIT) return false
    await mkdir(dirname(to), { recursive: true })
    await Bun.write(to, source)
    copied.add(to)
    counts[kind] += 1
    return true
}

/** The cleaned note of the store, and the files that its entry lists. */
async function copyNote(path: string): Promise<void> {
    if (!(await copy(join(store, 'notes'), 'notes', path))) return
    for (const file of attachmentsOf.get(path) ?? []) {
        if (!denied(file)) await copy(vault, 'files', file)
    }
}

// A link of a text card can lead to a published note, to a file that a
// published note uses, or to a canvas of the folder: nothing else is a target.
const index = new LinkIndex([...published, ...attachments, ...canvasSet])
for (const path of canvases) {
    await copy(vault, 'canvases', path)
    const canvas = readCanvas(await Bun.file(join(vault, path)).text())
    for (const node of canvas.nodes) {
        if (node.type === 'text') {
            for (const { path: file } of linksOf(node.text, path, index, new Set()).files) {
                if (attachments.has(file) && !denied(file)) await copy(vault, 'files', file)
            }
        } else if (node.type === 'file') {
            if (node.file.endsWith('.md')) {
                if (published.has(node.file)) await copyNote(node.file)
                else counts.withheld += 1
            } else if (canvasSet.has(node.file)) {
                // A card of another canvas of the folder is a link to its page.
            } else if (
                denied(node.file) ||
                node.file.toLowerCase().endsWith('.md') ||
                node.file.toLowerCase().endsWith('.canvas') ||
                !(await copy(vault, 'files', node.file))
            ) {
                counts.skipped += 1
            }
        }
    }
}
await Bun.write(
    join(EXTRA_FOLDER, 'site.json'),
    `${JSON.stringify({ notesSite, published: [...published].sort() })}\n`
)
process.stdout.write(
    `${String(counts.canvases)} canvases, ${String(counts.notes)} notes and ${String(counts.files)} files copied into ${EXTRA_FOLDER}; ` +
        `${String(counts.withheld)} cards of notes that are not published, ${String(counts.skipped)} cards of files that are not copied\n`
)
