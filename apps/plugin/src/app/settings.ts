import { isAbsolute } from 'node:path'
import { nodeDevice } from '../publishing/node/device.ts'
import { httpsMainSite } from '../publishing/node/main-site.ts'
import type { Device, ListRefresh, NoteTypes, Vault } from '../publishing/ports.ts'
import { envValue } from '../publishing/seal.ts'
import type { DeviceStorage } from './rename-journal.ts'

// The settings of a device (decision R67, ST6a of the tool study): the folder
// of the copy of the content store, the attachment folder (the deploy uploads
// its files to the object storage of the host, issue 32), and the git
// program, for an Obsidian that starts with another path of the system than a
// terminal. Then the settings of the deploy after a push (issue 32): the
// folder of the clean clone of the site code, the private target file, the
// private env file with the token, the bun program, and the time limit of a
// deploy. Then the number of actions that the Log tab keeps (issue 245).
// They are kept in the local storage of Obsidian, never in `data.json`: they
// never travel with the vault to another device.

export interface DeviceSettings {
    /** The folder of the copy of the content store: a git clone whose `origin` is the content store. */
    readonly contentStore: string
    /** The folder of the attachment storage. */
    readonly attachmentStorage: string
    /** The git program. Empty for `git` of the path of the system. */
    readonly git: string
    /** The folder of the clean clone of the site code, kept for deploys (issue 32). */
    readonly siteCode: string
    /** The private target file of the deployment. */
    readonly deployTarget: string
    /** The private env file of the deployment, with its token. Empty for none. */
    readonly deployEnvFile: string
    /** The bun program. Empty for `bun` of the path of the system. */
    readonly bun: string
    /** The time limit of a deploy, in minutes. Empty for 30. */
    readonly deployTimeout: string
    /** The number of actions that the Log tab keeps (issue 245), from 1 to 500. Empty for 50. */
    readonly logGroups: string
}

/** The key of the settings of this device in the local storage of Obsidian. */
export const SETTINGS_KEY = 'dsebastien-vault-publish-device'

function textOf(value: unknown, key: string): string {
    if (typeof value !== 'object' || value === null) {
        return ''
    }
    const field: unknown = (value as Record<string, unknown>)[key]
    return typeof field === 'string' ? field : ''
}

/** The settings of this device. A value that is not text reads as empty. */
export function loadSettings(storage: DeviceStorage): DeviceSettings {
    const kept = storage.loadLocalStorage(SETTINGS_KEY)
    return {
        contentStore: textOf(kept, 'contentStore'),
        attachmentStorage: textOf(kept, 'attachmentStorage'),
        git: textOf(kept, 'git'),
        siteCode: textOf(kept, 'siteCode'),
        deployTarget: textOf(kept, 'deployTarget'),
        deployEnvFile: textOf(kept, 'deployEnvFile'),
        bun: textOf(kept, 'bun'),
        deployTimeout: textOf(kept, 'deployTimeout'),
        logGroups: textOf(kept, 'logGroups')
    }
}

export function saveSettings(storage: DeviceStorage, settings: DeviceSettings): void {
    storage.saveLocalStorage(SETTINGS_KEY, {
        contentStore: settings.contentStore,
        attachmentStorage: settings.attachmentStorage,
        git: settings.git,
        siteCode: settings.siteCode,
        deployTarget: settings.deployTarget,
        deployEnvFile: settings.deployEnvFile,
        bun: settings.bun,
        deployTimeout: settings.deployTimeout,
        logGroups: settings.logGroups
    })
}

function folderOf(value: string, name: string): string {
    const path = value.trim()
    if (path === '') {
        throw new Error(`Set the folder of ${name} in the settings of Vault Publish`)
    }
    if (!isAbsolute(path)) {
        throw new Error(`The folder of ${name} must be an absolute path: "${path}"`)
    }
    return path
}

/**
 * The device of the settings, for the vault of Obsidian. It throws with a
 * message that names the setting to change.
 *
 * @param vault the folder of the vault; the rename journals of each of its
 * configuration folders are read (decision of the author R82)
 * @param writes makes the vault whose writes into the notes go through Obsidian
 */
export function deviceOf(
    settings: DeviceSettings,
    vault: string,
    noteTypes: NoteTypes,
    lists?: ListRefresh,
    writes?: (vault: Vault) => Vault,
    /** Hears the length of each git command of the content store (issue 231). */
    timing?: (step: string, ms: number) => void
): Device {
    const { contentStore, git } = pullOptionsOf(settings)
    const attachmentStorage = folderOf(settings.attachmentStorage, 'the attachment storage')
    const made = nodeDevice({
        vault,
        contentStore,
        attachmentStorage,
        noteTypes,
        ...(git === undefined ? {} : { git }),
        // The check of the originals on the main site (PUB-100).
        mainSite: httpsMainSite(),
        ...(timing === undefined ? {} : { timing })
    })
    // The writes into the notes go through the vault of Obsidian (`editorWrites`).
    const device = writes === undefined ? made : { ...made, vault: writes(made.vault) }
    return lists === undefined ? device : { ...device, lists }
}

/**
 * The paths of the pull of the copy (`pullContentStore`), with the checks of
 * the device: the folder of the copy and the git program are absolute paths.
 */
export function pullOptionsOf(settings: DeviceSettings): { contentStore: string; git?: string } {
    const contentStore = folderOf(settings.contentStore, 'the copy of the content store')
    const git = settings.git.trim()
    if (git !== '' && !isAbsolute(git)) {
        throw new Error(`The git program must be an absolute path: "${git}"`)
    }
    return git === '' ? { contentStore } : { contentStore, git }
}

/** The settings of the MCP server of this device (issue 41, decision of the author R68). */
export interface McpSettings {
    /** True when the plugin starts its MCP server. On by default. */
    readonly enabled: boolean
    /** The port on 127.0.0.1. */
    readonly port: number
}

/** The key of the settings of the MCP server in the local storage of Obsidian. */
export const MCP_SETTINGS_KEY = 'dsebastien-vault-publish-mcp'

/** The port of the MCP server on a new device: beside the Starter Kit (27125) and the REST API (27124). */
export const DEFAULT_MCP_PORT = 27126

/** The id of the key of the MCP server in the secret storage of Obsidian. */
export const MCP_KEY_SECRET = 'dsebastien-vault-publish-mcp-key'

/**
 * The variable of the `.env` file at the root of the vault that gives the
 * default port of the MCP server in that vault (issue 107): a test vault of
 * `bun run plugin:vault` sets 27127, so it and the real vault both start.
 */
export const MCP_PORT_VARIABLE = 'VAULT_PUBLISH_MCP_PORT'

/** The default port of the MCP server in a vault, from the text of its `.env` file: 27126 without a valid port. */
export function mcpPortOfVault(envFile: string | undefined): number {
    const value = envFile === undefined ? undefined : envValue(envFile, MCP_PORT_VARIABLE)
    const port = value === undefined || !/^\d+$/u.test(value) ? undefined : Number(value)
    return isPort(port) ? port : DEFAULT_MCP_PORT
}

/** True for a port that the server can take without the rights of the system. */
export function isPort(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 1024 && value <= 65_535
}

/**
 * The settings of the MCP server of this device. A value of another kind
 * reads as the default.
 *
 * @param defaultPort the port when the device keeps none: the port of the vault (`mcpPortOfVault`)
 */
export function loadMcpSettings(
    storage: DeviceStorage,
    defaultPort: number = DEFAULT_MCP_PORT
): McpSettings {
    const kept = storage.loadLocalStorage(MCP_SETTINGS_KEY)
    const field = (key: string): unknown =>
        typeof kept === 'object' && kept !== null
            ? (kept as Record<string, unknown>)[key]
            : undefined
    const enabled = field('enabled')
    const port = field('port')
    return {
        enabled: typeof enabled === 'boolean' ? enabled : true,
        port: isPort(port) ? port : defaultPort
    }
}

/**
 * Turns the MCP server on or off, and keeps the port only when the device
 * applied one: the port of the vault (`mcpPortOfVault`) stays a default and
 * never becomes a setting of the device (issue 107).
 */
export function saveMcpEnabled(storage: DeviceStorage, enabled: boolean): void {
    const kept = storage.loadLocalStorage(MCP_SETTINGS_KEY)
    const port =
        typeof kept === 'object' && kept !== null
            ? (kept as Record<string, unknown>)['port']
            : undefined
    storage.saveLocalStorage(MCP_SETTINGS_KEY, isPort(port) ? { enabled, port } : { enabled })
}

export function saveMcpSettings(storage: DeviceStorage, settings: McpSettings): void {
    storage.saveLocalStorage(MCP_SETTINGS_KEY, { enabled: settings.enabled, port: settings.port })
}

/** What the plugin needs of the secret storage of Obsidian. */
export interface Secrets {
    getSecret(id: string): string | null
    setSecret(id: string, secret: string): void
}

/** A new key: 32 random bytes in base64url. */
export function newKey(random: (size: number) => Uint8Array): string {
    return Buffer.from(random(32)).toString('base64url')
}

/** The key of the MCP server of this device. The first start makes it and keeps it in the secret storage. */
export function keyOf(secrets: Secrets, random: (size: number) => Uint8Array): string {
    const kept = secrets.getSecret(MCP_KEY_SECRET)
    if (kept !== null && kept !== '') {
        return kept
    }
    const key = newKey(random)
    secrets.setSecret(MCP_KEY_SECRET, key)
    return key
}

/** The command that adds the MCP server of this device to Claude Code. */
export function claudeCommandOf(port: number, key: string): string {
    return `claude mcp add --scope local --transport http vault-publish http://127.0.0.1:${String(port)}/mcp --header "Authorization: Bearer ${key}"`
}

/**
 * The key of the mark of an owed refresh of the lists after a run (R131), in
 * the local storage of Obsidian: no setting of the author, no row in the
 * settings tab. It is set before a run writes `public_note`, and cleared when
 * a refresh after a run runs to its end. It is of this device only.
 */
export const REFRESH_OWED_KEY = 'dsebastien-vault-publish-refresh-owed'

/**
 * The mark of an owed refresh (R131, issue 231): `false` when nothing is
 * owed, `true` when every note is (a mark of the older build, or a run that
 * can have written before its notes are known), or the paths of the notes
 * that are still to refresh.
 */
export type RefreshOwed = boolean | readonly string[]

/** The mark of an owed refresh (R131): a value that is no `true` and no list of paths is no mark. */
export function loadRefreshOwed(storage: DeviceStorage): RefreshOwed {
    const value: unknown = storage.loadLocalStorage(REFRESH_OWED_KEY)
    if (value === true) {
        return true
    }
    return Array.isArray(value) && value.length > 0 && value.every((one) => typeof one === 'string')
        ? value
        : false
}

/** Sets or clears the mark of an owed refresh (R131), or keeps the notes still to refresh. */
export function saveRefreshOwed(storage: DeviceStorage, owed: RefreshOwed): void {
    storage.saveLocalStorage(REFRESH_OWED_KEY, owed)
}

/**
 * The key of the layout of the lists of the publication center (issue 235)
 * in the local storage of Obsidian: a tree of folders or the flat lists.
 */
export const LIST_LAYOUT_KEY = 'dsebastien-vault-publish-list-layout'

/** How the lists of the center show their rows (issue 235): a tree of folders, or flat paths. */
export type ListLayout = 'tree' | 'flat'

/** The layout of the lists that the author chose on this device: the tree by default. */
export function loadListLayout(storage: DeviceStorage): ListLayout {
    return storage.loadLocalStorage(LIST_LAYOUT_KEY) === 'flat' ? 'flat' : 'tree'
}

/** Keeps the layout of the lists that the author chose (issue 235). */
export function saveListLayout(storage: DeviceStorage, layout: ListLayout): void {
    storage.saveLocalStorage(LIST_LAYOUT_KEY, layout)
}
