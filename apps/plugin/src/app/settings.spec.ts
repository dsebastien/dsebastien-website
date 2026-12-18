import { describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
    claudeCommandOf,
    deviceOf,
    keyOf,
    LIST_LAYOUT_KEY,
    loadListLayout,
    saveListLayout,
    loadMcpSettings,
    loadSettings,
    mcpPortOfVault,
    MCP_KEY_SECRET,
    MCP_SETTINGS_KEY,
    newKey,
    pullOptionsOf,
    loadRefreshOwed,
    REFRESH_OWED_KEY,
    saveRefreshOwed,
    saveMcpEnabled,
    saveMcpSettings,
    saveSettings,
    SETTINGS_KEY
} from './settings.ts'
import type { DeviceStorage } from './rename-journal.ts'

// The settings of a device (decision R67): the folder of the copy of the
// content store, the folder of the attachment storage and the git program.
// They are kept in the local storage of Obsidian, so they never travel with
// the vault to another device.

function storage(values: Record<string, unknown> = {}): DeviceStorage & {
    values: Map<string, unknown>
} {
    const kept = new Map(Object.entries(values))
    return {
        values: kept,
        loadLocalStorage: (key) => kept.get(key) ?? null,
        saveLocalStorage: (key, data) => {
            kept.set(key, data)
        }
    }
}

/** The settings of the deploy of a device where none is set (issue 32). */
const NO_DEPLOY = {
    siteCode: '',
    deployTarget: '',
    deployEnvFile: '',
    bun: '',
    deployTimeout: '',
    logGroups: ''
}

const NO_TYPES = { recognize: () => Promise.resolve({ success: true, data: [] }) }

describe('the settings of a device', () => {
    test('are empty on a new device', () => {
        expect(loadSettings(storage())).toEqual({
            contentStore: '',
            attachmentStorage: '',
            git: '',
            ...NO_DEPLOY
        })
    })

    test('are kept in the local storage of Obsidian', () => {
        const kept = storage()
        saveSettings(kept, {
            contentStore: '/data/copy',
            attachmentStorage: '/data/files',
            git: '',
            ...NO_DEPLOY
        })

        expect(kept.values.get(SETTINGS_KEY)).toEqual({
            contentStore: '/data/copy',
            attachmentStorage: '/data/files',
            git: '',
            ...NO_DEPLOY
        })
        expect(loadSettings(kept)).toEqual({
            contentStore: '/data/copy',
            attachmentStorage: '/data/files',
            git: '',
            ...NO_DEPLOY
        })
    })

    test('keep the settings of the deploy (issue 32)', () => {
        const kept = storage()
        const settings = {
            contentStore: '/data/copy',
            attachmentStorage: '/data/files',
            git: '',
            siteCode: '/work/site-code',
            deployTarget: '/private/target.json',
            deployEnvFile: '/private/deploy.env',
            bun: '/opt/bun/bin/bun',
            deployTimeout: '45',
            logGroups: ''
        }
        saveSettings(kept, settings)

        expect(kept.values.get(SETTINGS_KEY)).toEqual(settings)
        expect(loadSettings(kept)).toEqual(settings)
    })

    test('keep the number of actions kept in the log (issue 245)', () => {
        const kept = storage()
        const settings = {
            contentStore: '/data/copy',
            attachmentStorage: '/data/files',
            git: '',
            ...NO_DEPLOY,
            logGroups: '120'
        }
        saveSettings(kept, settings)

        expect(kept.values.get(SETTINGS_KEY)).toEqual(settings)
        expect(loadSettings(kept).logGroups).toBe('120')
    })

    test('read a value that is not text as empty', () => {
        expect(
            loadSettings(storage({ [SETTINGS_KEY]: { contentStore: 3, attachmentStorage: '/a' } }))
        ).toEqual({ contentStore: '', attachmentStorage: '/a', git: '', ...NO_DEPLOY })
        expect(loadSettings(storage({ [SETTINGS_KEY]: 'text' }))).toEqual({
            contentStore: '',
            attachmentStorage: '',
            git: '',
            ...NO_DEPLOY
        })
    })
})

describe('the device of the settings', () => {
    const vault = join('/', 'vaults', 'notes')

    test('names the missing setting', () => {
        expect(() =>
            deviceOf(
                { contentStore: '', attachmentStorage: '/a', git: '', ...NO_DEPLOY },
                vault,
                NO_TYPES
            )
        ).toThrow(
            'Set the folder of the copy of the content store in the settings of Vault Publish'
        )
        expect(() =>
            deviceOf(
                { contentStore: '/c', attachmentStorage: '', git: '', ...NO_DEPLOY },
                vault,
                NO_TYPES
            )
        ).toThrow('Set the folder of the attachment storage in the settings of Vault Publish')
    })

    test('wants absolute paths', () => {
        expect(() =>
            deviceOf(
                { contentStore: 'copy', attachmentStorage: '/a', git: '', ...NO_DEPLOY },
                vault,
                NO_TYPES
            )
        ).toThrow('The folder of the copy of the content store must be an absolute path: "copy"')
        expect(() =>
            deviceOf(
                { contentStore: '/c', attachmentStorage: '/a', git: 'bin/git', ...NO_DEPLOY },
                vault,
                NO_TYPES
            )
        ).toThrow('The git program must be an absolute path: "bin/git"')
    })

    test('reads the rename journals of every configuration folder of the vault', async () => {
        const cache = join(import.meta.dir, '..', '..', '.cache')
        await mkdir(cache, { recursive: true })
        const folder = await mkdtemp(join(cache, 'settings-spec-'))
        try {
            const journals = join(
                folder,
                '.config-of-obsidian',
                'plugins',
                'dsebastien-vault-publish',
                'renames'
            )
            await mkdir(journals, { recursive: true })
            await writeFile(join(journals, '00000000000000aa.jsonl'), '')
            const other = join(
                folder,
                '.obsidian',
                'plugins',
                'dsebastien-vault-publish',
                'renames'
            )
            await mkdir(other, { recursive: true })
            await writeFile(join(other, '00000000000000bb.jsonl'), '')
            const device = deviceOf(
                { contentStore: '/c', attachmentStorage: '/a', git: '', ...NO_DEPLOY },
                folder,
                NO_TYPES
            )
            expect((await device.renames.list()).sort()).toEqual([
                '00000000000000aa.jsonl',
                '00000000000000bb.jsonl'
            ])
        } finally {
            // Remove only the folder that this test made.
            await rm(folder, { recursive: true, force: true })
        }
    })
})

describe('the pull of the settings', () => {
    test('takes the same checked paths as the device', () => {
        expect(
            pullOptionsOf({
                contentStore: ' /data/copy ',
                attachmentStorage: '',
                git: ' /usr/bin/git ',
                ...NO_DEPLOY
            })
        ).toEqual({ contentStore: '/data/copy', git: '/usr/bin/git' })
        expect(
            pullOptionsOf({
                contentStore: '/data/copy',
                attachmentStorage: '',
                git: '',
                ...NO_DEPLOY
            })
        ).toEqual({
            contentStore: '/data/copy'
        })
        expect(() =>
            pullOptionsOf({ contentStore: 'copy', attachmentStorage: '', git: '', ...NO_DEPLOY })
        ).toThrow('The folder of the copy of the content store must be an absolute path: "copy"')
        expect(() =>
            pullOptionsOf({ contentStore: '/c', attachmentStorage: '', git: 'git', ...NO_DEPLOY })
        ).toThrow('The git program must be an absolute path: "git"')
    })
})

describe('the settings of the MCP server of a device (issue 41)', () => {
    test('are on, at port 27126, on a new device', () => {
        expect(loadMcpSettings(storage())).toEqual({ enabled: true, port: 27126 })
    })

    test('are kept in the local storage of Obsidian, apart from the folders', () => {
        const kept = storage()
        saveMcpSettings(kept, { enabled: false, port: 30001 })

        expect(kept.values.get(MCP_SETTINGS_KEY)).toEqual({ enabled: false, port: 30001 })
        expect(loadMcpSettings(kept)).toEqual({ enabled: false, port: 30001 })
        expect(kept.values.has(SETTINGS_KEY)).toBe(false)
    })

    test('read a value of another kind, or a port outside 1024 to 65535, as the default', () => {
        const cases: [unknown, boolean][] = [
            [{ enabled: 'no', port: '30001' }, true],
            [{ enabled: false, port: 80 }, false],
            [{ enabled: false, port: 65_536 }, false],
            [{ enabled: false, port: 30_001.5 }, false],
            ['text', true]
        ]
        for (const [kept, enabled] of cases) {
            expect(loadMcpSettings(storage({ [MCP_SETTINGS_KEY]: kept }))).toEqual({
                enabled,
                port: 27126
            })
        }
    })

    test('take the default port of the vault from its .env file, so a test vault and the real vault differ (issue 107)', () => {
        expect(mcpPortOfVault('VAULT_PUBLISH_MCP_PORT=27127')).toBe(27127)
        expect(mcpPortOfVault('# a comment\nexport VAULT_PUBLISH_MCP_PORT = "30001"\n')).toBe(
            30_001
        )
        for (const text of [
            undefined,
            '',
            'VAULT_PUBLISH_MCP_PORT=80',
            'VAULT_PUBLISH_MCP_PORT=port'
        ]) {
            expect(mcpPortOfVault(text), String(text)).toBe(27126)
        }
        expect(loadMcpSettings(storage(), 27127)).toEqual({ enabled: true, port: 27127 })
        // The port of the settings tab of the device wins.
        const kept = storage({ [MCP_SETTINGS_KEY]: { enabled: true, port: 30001 } })
        expect(loadMcpSettings(kept, 27127)).toEqual({ enabled: true, port: 30001 })
    })

    test('the toggle keeps no port that the device did not apply: the port of the vault stays a default (issue 107)', () => {
        const fresh = storage()
        saveMcpEnabled(fresh, false)
        expect(fresh.values.get(MCP_SETTINGS_KEY)).toEqual({ enabled: false })
        expect(loadMcpSettings(fresh, 27127)).toEqual({ enabled: false, port: 27127 })

        const applied = storage({ [MCP_SETTINGS_KEY]: { enabled: true, port: 30001 } })
        saveMcpEnabled(applied, false)
        expect(applied.values.get(MCP_SETTINGS_KEY)).toEqual({ enabled: false, port: 30001 })
    })
})

describe('the key of the MCP server', () => {
    function secrets(values: Record<string, string> = {}): {
        values: Map<string, string>
        getSecret(id: string): string | null
        setSecret(id: string, secret: string): void
    } {
        const kept = new Map(Object.entries(values))
        return {
            values: kept,
            getSecret: (id) => kept.get(id) ?? null,
            setSecret: (id, secret) => {
                kept.set(id, secret)
            }
        }
    }

    const random = (size: number): Uint8Array => new Uint8Array(size).fill(7)

    test('is made at the first start and kept in the secret storage of Obsidian', () => {
        const kept = secrets()

        const key = keyOf(kept, random)

        expect(key).toBe(newKey(random))
        expect(kept.values.get(MCP_KEY_SECRET)).toBe(key)
        expect(keyOf(kept, () => new Uint8Array(32))).toBe(key)
    })

    test('is 32 random bytes in base64url', () => {
        expect(newKey(random)).toMatch(/^[A-Za-z0-9_-]{43}$/)
        expect(newKey(random)).not.toBe(newKey((size) => new Uint8Array(size).fill(8)))
    })

    test('a key that is empty is made again', () => {
        const kept = secrets({ [MCP_KEY_SECRET]: '' })

        expect(keyOf(kept, random)).toBe(newKey(random))
    })

    test('the id of the secret is one that Obsidian takes', () => {
        expect(MCP_KEY_SECRET).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    })

    test('the command for Claude Code names the address and the key', () => {
        expect(claudeCommandOf(27126, 'k3y')).toBe(
            'claude mcp add --scope local --transport http vault-publish http://127.0.0.1:27126/mcp --header "Authorization: Bearer k3y"'
        )
    })
})

describe('the mark of an owed refresh of the lists (R131)', () => {
    test('is one key of the local storage, unset by default, and no setting of the device', () => {
        const kept = storage()
        expect(loadRefreshOwed(kept)).toBe(false)
        saveRefreshOwed(kept, true)
        expect(kept.values.get(REFRESH_OWED_KEY)).toBe(true)
        expect(loadRefreshOwed(kept)).toBe(true)
        expect(kept.values.has(SETTINGS_KEY)).toBe(false)
        saveRefreshOwed(kept, false)
        expect(loadRefreshOwed(kept)).toBe(false)
        expect(loadRefreshOwed(storage({ [REFRESH_OWED_KEY]: 'yes' }))).toBe(false)
    })

    // Issue 231: the mark keeps the notes still to refresh; the older build wrote `true`.
    test('keeps the paths of the notes still to refresh, and reads the older true as every note', () => {
        const kept = storage()
        saveRefreshOwed(kept, ['A.md', 'B.md'])
        expect(loadRefreshOwed(kept)).toEqual(['A.md', 'B.md'])
        expect(loadRefreshOwed(storage({ [REFRESH_OWED_KEY]: true }))).toBe(true)
        expect(loadRefreshOwed(storage({ [REFRESH_OWED_KEY]: [1] }))).toBe(false)
        expect(loadRefreshOwed(storage({ [REFRESH_OWED_KEY]: [] }))).toBe(false)
    })
})

describe('the layout of the lists of the center (issue 235)', () => {
    test('a tree by default; the choice of Flat is kept in the local storage of the device', () => {
        const kept = storage()
        expect(loadListLayout(kept)).toBe('tree')
        saveListLayout(kept, 'flat')
        expect(kept.values.get(LIST_LAYOUT_KEY)).toBe('flat')
        expect(loadListLayout(kept)).toBe('flat')
        saveListLayout(kept, 'tree')
        expect(loadListLayout(kept)).toBe('tree')
    })

    test('a value that is no layout reads as the tree', () => {
        expect(loadListLayout(storage({ [LIST_LAYOUT_KEY]: 'grid' }))).toBe('tree')
        expect(loadListLayout(storage({ [LIST_LAYOUT_KEY]: 3 }))).toBe('tree')
    })
})
