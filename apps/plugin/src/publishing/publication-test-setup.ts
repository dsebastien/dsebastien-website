import { expect } from 'bun:test'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
    copyFixtureVault,
    gitEnvironment,
    makeContentStoreCopy,
    memoryGit,
    placesFromTemplate,
    testDevice,
    sealHead,
    type TestStores
} from '@dsebastien-website/testing'
import type { Device, Vault } from './ports.ts'
import { plan, publish } from './tool.ts'

// The set-up of the tests of a publication (issue 31), shared by
// `publication.spec.ts` (on the content store in memory, issue 247) and
// `publication-git.spec.ts` (on real git): the constants of the fixture vault,
// the set-up of a device, and the helpers that read the copy and the content
// store. `setUp` and `git` work on both kinds of stores.

// The expected hashes were computed with `sha256sum`, not with this code.

export const NOTE = '10 Garden/Frost dates explained.md'
export const SECOND = '10 Garden/Compost basics.md'
export const TIME = '2031-04-01T08:00:00Z'
export const RUN = { time: TIME, device: 'garden-shed', face: 'plugin' } as const
export const NOTE_ID = '203d446940c02032'
export const NOTE_HASH = 'sha256:0272965e3663dcff6c10306e1d6f76d41005e50d7cf9fa72db8fad03caa76e1b'

// The hash of `fixtures/configuration.json`, and the hash of a manifest without entries.
export const CONFIGURATION_HASH =
    'sha256:e06bbfc5161c72405ce2776eab77bc0001e63cdfc935e664fe5e8be0d98b9a12'
export const EMPTY_MANIFEST_HASH =
    'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

/** The note with the ignore property: a guard now excludes it. */
export const IGNORED_NOTE = '---\npublish_ignore: true\n---\nPrivate now.\n'

export const NOTE_TEXT = `---
tags:
  - type/note
ai_generated: true
created: 2031-03-07T07:00
updated: 2031-03-07T07:02
---

# Frost dates explained

The last frost date is the average day of the last frost in spring. Tender plants go out after it.
`

export const MANIFEST_ENTRY = `{
  "aliases": [],
  "attachments": [],
  "cleanedHash": "${NOTE_HASH}",
  "cleaningVersion": 5,
  "fingerprints": {
    "hashes": [
      "sha256:4556df0aa453e15b0dc5dd05293fc6f57333c2ef45a24e79913eeb8376e5a600"
    ],
    "ignoredProperties": [
      "created",
      "updated"
    ]
  },
  "firstPublished": "${TIME}",
  "formerPaths": [],
  "id": "${NOTE_ID}",
  "lastPublished": "${TIME}",
  "links": [],
  "path": "${NOTE}",
  "sourceHash": "${NOTE_HASH}",
  "state": "published"
}
`

export const PLAN_RECORD = `{
  "plan": {
    "edits": [],
    "forcedRemove": [],
    "guardedAttachments": [],
    "move": [],
    "publish": [
      "${NOTE}"
    ],
    "remove": [],
    "update": []
  },
  "selection": {
    "accept": [],
    "hold": [],
    "include": [
      "${NOTE}"
    ],
    "pair": [],
    "remove": []
  },
  "state": {
    "configuration": "${CONFIGURATION_HASH}",
    "journals": "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    "manifest": "${EMPTY_MANIFEST_HASH}",
    "notes": [
      {
        "aliases": [],
        "attachments": [],
        "cleanedHash": "${NOTE_HASH}",
        "links": [],
        "path": "${NOTE}",
        "sourceHash": "${NOTE_HASH}"
      }
    ],
    "renames": "none"
  }
}
`

export interface Setup {
    stores: TestStores
    vault: string
    copy: string
    device: Device
}

export async function setUp(stores: TestStores): Promise<Setup> {
    const vault = await copyFixtureVault(stores)
    const copy = await makeContentStoreCopy(stores)
    return {
        stores,
        vault,
        copy,
        device: testDevice({
            vault,
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage
        })
    }
}

/**
 * `setUp()`, then the publication of NOTE: the set-up of the tests of a copy
 * with a published note, here and in `queue-test-setup.ts`. On git, the plan
 * and the publication run one time per test file (`placesFromTemplate()`): in
 * a test, they were about 50 git processes of the 66 of a test of
 * `queue-git-manifest.spec.ts` (1.5 s alone on Windows, more than 5 s on the
 * loaded machine of a whole run).
 */
export async function setUpPublished(stores: TestStores): Promise<Setup> {
    const places = await placesFromTemplate(stores, 'published-note', async (template) => {
        const device = testDevice(template)
        await publish(device, (await plan(device, { include: [NOTE] })).id, RUN)
    })
    return { stores, vault: places.vault, copy: places.contentStore, device: testDevice(places) }
}

/**
 * Commits every change of the copy and pushes it, as another device would: the
 * tool reads the files of the last commit of the copy.
 */
export async function commitInCopy(copy: string, message: string): Promise<void> {
    await git('-C', copy, 'add', '--all')
    await git('-C', copy, 'commit', '--quiet', '--message', message)
    // Sealed, as the tool of another device seals its commits (R104).
    await sealHead(copy)
    await git('-C', copy, 'push', '--quiet', 'origin', 'HEAD:main')
}

export async function git(...args: string[]): Promise<string> {
    // A copy or a content store in memory answers as git (issue 247).
    const memory = await memoryGit(args)
    if (memory !== undefined) {
        return memory.trimEnd()
    }
    const child = Bun.spawn(['git', ...args], { env: gitEnvironment(), stdout: 'pipe' })
    const stdout = await new Response(child.stdout).text()
    expect(await child.exited).toBe(0)
    return stdout.trimEnd()
}

export async function exists(path: string): Promise<boolean> {
    try {
        await stat(path)
        return true
    } catch {
        return false
    }
}

/**
 * Every file of a folder, by its path with slashes, with a hash of its bytes:
 * a picture to compare before and after. The files of a git folder `.git` at
 * its root are left out, unless `git` is true.
 */
export async function picture(
    folder: string,
    options: { readonly git?: boolean } = {}
): Promise<Record<string, string>> {
    const entries = await readdir(folder, { recursive: true, withFileTypes: true })
    const files: Record<string, string> = {}
    for (const entry of entries) {
        const path = join(entry.parentPath, entry.name)
        // The path inside the folder with slashes: on Windows the separator is a backslash.
        const name = path.slice(folder.length + 1).replaceAll('\\', '/')
        if (entry.isFile() && (options.git === true || !name.startsWith('.git/'))) {
            const hash = new Bun.CryptoHasher('sha256').update(await Bun.file(path).bytes())
            files[name] = hash.digest('hex')
        }
    }
    return files
}

/** The device with a vault that records the path of each read of a file, text or bytes. */
export function spiedDevice(device: Device, reads: string[]): Device {
    const spied = (vault: Vault): Vault => ({
        ...vault,
        read: (path) => {
            reads.push(path)
            return vault.read(path)
        },
        readBytes: (path) => {
            reads.push(path)
            return vault.readBytes(path)
        },
        forRun: () => spied(vault.forRun())
    })
    return { ...device, vault: spied(device.vault) }
}
