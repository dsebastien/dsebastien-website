import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
    gitEnvironment,
    makeContentStoreCopy,
    memoryGit,
    sealHead,
    testDevice,
    type TestStores
} from '@dsebastien-website/testing'
import type { Device } from './ports.ts'
import { plan, publish } from './tool.ts'
import type { Run } from './tool.ts'

// The set-up of the tests of the edits of the guards (issue 42), shared by
// `guard-edits.spec.ts` (on the content store in memory, issue 247) and
// `guard-edits-git.spec.ts` (on real git): the small invented vault, the
// set-up of a device, and the helpers that read the copy and the content
// store. `setUp` and `git` work on both kinds of stores.

export const VAULT: Record<string, string> = {
    'Notes/Public.md': 'Public\n',
    'Notes/Draft.md': 'Draft\n',
    'Notes/Kept.md': '---\npublish_ignore: true\n---\nKept\n',
    'Mixed/Shown.md': 'Shown\n',
    'Private/Diary.md': 'Diary\n',
    'Locked/Secret.md': 'Secret\n'
}

export const CONFIGURATION = '{\n  "denyList": [\n    "Locked"\n  ]\n}\n'
export const WITH_PRIVATE = '{\n  "denyList": [\n    "Locked",\n    "Private"\n  ]\n}\n'

export const AGENT: Run = {
    time: '2031-06-01T09:00:00Z',
    device: 'garden-shed',
    face: 'mcp-server'
}
export const PROGRAM: Run = {
    time: '2031-06-01T09:30:00Z',
    device: 'garden-shed',
    face: 'command-line'
}
export const AUTHOR: Run = { time: '2031-06-01T10:00:00Z', device: 'garden-shed', face: 'plugin' }

export interface Setup {
    readonly vault: string
    readonly copy: string
    readonly device: Device
}

export async function git(cwd: string, ...args: string[]): Promise<string> {
    // A copy or a content store in memory answers as git (issue 247).
    const memory = await memoryGit(['-C', cwd, ...args])
    if (memory !== undefined) {
        return memory.trimEnd()
    }
    const child = Bun.spawn(['git', ...args], {
        cwd,
        env: gitEnvironment(),
        stdout: 'pipe',
        stderr: 'pipe'
    })
    const [output, errors] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text()
    ])
    if ((await child.exited) !== 0) {
        throw new Error(`git ${args.join(' ')} failed: ${errors.trim()}`)
    }
    return output.trimEnd()
}

export async function writeFiles(folder: string, files: Record<string, string>): Promise<void> {
    for (const [path, text] of Object.entries(files)) {
        await mkdir(dirname(join(folder, path)), { recursive: true })
        await writeFile(join(folder, path), text)
    }
}

/** Another device: it writes files into the content store and pushes them. */
export async function pushFiles(copy: string, files: Record<string, string>): Promise<void> {
    await writeFiles(copy, files)
    await git(copy, 'add', '--', ...Object.keys(files))
    await git(copy, 'commit', '--quiet', '--message', 'A change of another device')
    await sealHead(copy)
    await git(copy, 'push', '--quiet', 'origin', 'HEAD:main')
}

export async function setUp(stores: TestStores, configuration = CONFIGURATION): Promise<Setup> {
    const vault = join(stores.root, 'vault')
    await writeFiles(vault, VAULT)
    const copy = await makeContentStoreCopy(stores)
    await pushFiles(copy, { 'configuration.json': configuration })
    return {
        vault,
        copy,
        device: testDevice({
            vault,
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage
        })
    }
}

/** The text of a file, or `null` when it does not exist. */
export async function textOf(path: string): Promise<string | null> {
    try {
        return await readFile(path, 'utf8')
    } catch {
        return null
    }
}

/** The text of a file in the branch `main` of the content store. */
export async function inStore(stores: TestStores, path: string): Promise<string | null> {
    try {
        return `${await git(stores.contentStore, 'show', `main:${path}`)}\n`
    } catch {
        return null
    }
}

/** Publishes the notes of the paths, as the author would. */
export async function publishNotes(device: Device, paths: string[], time: string): Promise<void> {
    const planned = await plan(device, { include: paths })
    await publish(device, planned.id, { ...AUTHOR, time })
}

/** The journal of another device in the vault: its lines move notes. */
export const JOURNAL = '.obsidian/plugins/dsebastien-vault-publish/renames/00000000000000aa.jsonl'

export function journalLine(from: string, to: string): string {
    return `${JSON.stringify({ from, kind: 'note', time: '2031-06-01T08:30:00Z', to })}\n`
}
