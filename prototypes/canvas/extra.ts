import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Vault, VaultCanvas, VaultFile, VaultNote } from './vault.ts'

// A second vault for the prototype of issue 82, outside git: the folder that
// `import.ts` writes (`.content/real/`, which git ignores). The author judges
// the prototype on his own canvases there. Nothing in this file names a note
// or a path of a vault.
//
//     site.json            the site of the notes, and the vault paths of the published notes
//     canvases/<path>      the canvases, as the vault has them
//     notes/<path>         the cleaned notes that the cards show
//     files/<path>         the files that the cards and those notes show

/** The folder of the second vault. */
export const EXTRA_FOLDER = join(import.meta.dirname, '../../.content/real')

const CONTENT_TYPES: Readonly<Record<string, string>> = {
    avif: 'image/avif',
    gif: 'image/gif',
    jpeg: 'image/jpeg',
    jpg: 'image/jpeg',
    mp3: 'audio/mpeg',
    mp4: 'video/mp4',
    pdf: 'application/pdf',
    png: 'image/png',
    svg: 'image/svg+xml',
    webm: 'video/webm',
    webp: 'image/webp'
}

/** The files below a folder, as paths with `/` from it. Empty when the folder does not exist. */
async function filesBelow(folder: string): Promise<string[]> {
    try {
        const entries = await readdir(folder, { recursive: true, withFileTypes: true })
        return entries
            .filter((entry) => entry.isFile())
            .map((entry) =>
                join(entry.parentPath, entry.name)
                    .slice(folder.length + 1)
                    .replaceAll('\\', '/')
            )
            .sort()
    } catch {
        return []
    }
}

/** The second vault, or `undefined` when its folder does not exist. */
export async function extraVault(folder = EXTRA_FOLDER): Promise<Vault | undefined> {
    const description = Bun.file(join(folder, 'site.json'))
    if (!(await description.exists())) return undefined
    const data: unknown = await description.json()
    if (typeof data !== 'object' || data === null) throw new Error('site.json is not an object')
    const { notesSite, published } = data as Record<string, unknown>
    if (
        typeof notesSite !== 'string' ||
        !Array.isArray(published) ||
        !published.every((path) => typeof path === 'string')
    ) {
        throw new Error('site.json has no site of the notes or no list of published notes')
    }
    const held = new Set(await filesBelow(join(folder, 'notes')))
    const notes: VaultNote[] = []
    for (const path of published) {
        notes.push(
            held.has(path)
                ? {
                      path,
                      published: true,
                      text: await Bun.file(join(folder, 'notes', path)).text()
                  }
                : { path, published: true }
        )
    }
    const files: VaultFile[] = (await filesBelow(join(folder, 'files'))).map((path) => ({
        path,
        contentType:
            CONTENT_TYPES[path.slice(path.lastIndexOf('.') + 1).toLowerCase()] ??
            'application/octet-stream',
        bytes: () => Bun.file(join(folder, 'files', path)).bytes()
    }))
    const canvases: VaultCanvas[] = (await filesBelow(join(folder, 'canvases'))).map((path) => ({
        path,
        published: true,
        text: () => Bun.file(join(folder, 'canvases', path)).text()
    }))
    return { notes, files, canvases, notesSite }
}
