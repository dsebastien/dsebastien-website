import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { copyFixtureVault, makeContentStoreCopy, makeTestStores } from '@dsebastien-website/testing'

// Acceptance criterion of issue 29: the plugin loads in a test vault. Since
// issue 37 it records the renames of the vault in the rename journal of the
// device, and since issue 39 it adds the publication center: a view, its
// commands, a settings tab and a status bar item. It runs no check at load.
//
// The test builds the plugin as a release and loads the bundle the way
// Obsidian does: it requires `main.js`, makes the default export with an app
// and a manifest, and calls `onload`. The `obsidian` module exists only inside
// Obsidian, so the test gives a stand-in whose `Plugin` class records every
// call. The load in a real vault is checked by hand (documentation/Configuration.md).
const PLUGIN = fileURLToPath(new URL('..', import.meta.url))

/** The methods with which a plugin adds something to Obsidian. */
const REGISTRATIONS = [
    'addCommand',
    'addRibbonIcon',
    'addSettingTab',
    'addStatusBarItem',
    'registerView',
    'registerEvent',
    'registerInterval',
    'registerDomEvent',
    'registerExtensions',
    'registerMarkdownPostProcessor',
    'registerMarkdownCodeBlockProcessor',
    'registerEditorExtension',
    'registerObsidianProtocolHandler',
    'loadData',
    'saveData'
] as const

const calls: string[] = []
/** The first argument of each registration, by its method. */
const registered = new Map<string, unknown[]>()

class Plugin {
    constructor(
        readonly app: unknown,
        readonly manifest: unknown
    ) {}
}

/** An element of the status bar: the test keeps its texts. */
class StandInElement {
    readonly texts: string[] = []
    readonly attributes = new Map<string, string>()
    hidden = false
    addClass(): void {}
    empty(): void {
        this.texts.length = 0
    }
    hide(): void {
        this.hidden = true
    }
    show(): void {
        this.hidden = false
    }
    createSpan(options?: { text?: string }): StandInElement {
        if (options?.text !== undefined) {
            this.texts.push(options.text)
        }
        return new StandInElement()
    }
    setAttribute(name: string, value: string): void {
        this.attributes.set(name, value)
    }
    createEl(_tag: string, options?: { text?: string }): StandInElement {
        return this.createSpan(options)
    }
}
const statusBar = new StandInElement()

/** A control of a row of the settings tab: the test keeps its text and its handlers. */
class StandInControl {
    text = ''
    value: unknown
    changed: ((value: never) => unknown) | undefined
    clicked: (() => unknown) | undefined
    /** The field of a text control: its attributes, and the handler of each of its events. */
    readonly inputEl = {
        attributes: new Map<string, string>(),
        listeners: new Map<string, () => void>(),
        setAttribute(name: string, value: string): void {
            this.attributes.set(name, value)
        },
        addEventListener(type: string, listener: () => void): void {
            this.listeners.set(type, listener)
        }
    }
    getValue(): string {
        return typeof this.value === 'string' ? this.value : ''
    }
    setButtonText(text: string): this {
        this.text = text
        return this
    }
    setValue(value: unknown): this {
        this.value = value
        return this
    }
    setPlaceholder(): this {
        return this
    }
    setDestructive(): this {
        return this
    }
    setCta(): this {
        return this
    }
    onChange(handler: (value: never) => unknown): this {
        this.changed = handler
        return this
    }
    onClick(handler: () => unknown): this {
        this.clicked = handler
        return this
    }
}

/** The rows of the settings tab and of the dialogs, in the order that the plugin made them. */
const rows: Setting[] = []

/** A row of the settings of Obsidian: the test keeps its name and its controls. */
class Setting {
    name = ''
    readonly controls: StandInControl[] = []
    constructor() {
        rows.push(this)
    }
    setName(name: string): this {
        this.name = name
        return this
    }
    setDesc(): this {
        return this
    }
    setHeading(): this {
        return this
    }
    #add(make: (control: StandInControl) => unknown): this {
        const control = new StandInControl()
        this.controls.push(control)
        make(control)
        return this
    }
    addText(make: (control: StandInControl) => unknown): this {
        return this.#add(make)
    }
    addToggle(make: (control: StandInControl) => unknown): this {
        return this.#add(make)
    }
    addButton(make: (control: StandInControl) => unknown): this {
        return this.#add(make)
    }
}

/** A settings tab: its rows go into an element of the test. */
class PluginSettingTab {
    readonly containerEl = new StandInElement()
    constructor(readonly app: unknown) {}
}

/** A dialog: it opens at once, and its rows go into an element of the test. */
class Modal {
    readonly contentEl = new StandInElement()
    constructor(readonly app: unknown) {}
    setTitle(): void {}
    open(): void {
        ;(this as unknown as { onOpen?: () => void }).onOpen?.()
    }
    close(): void {
        ;(this as unknown as { onClose?: () => void }).onClose?.()
    }
}

/** The classes of Obsidian that the plugin extends: the test never makes one. */
class StandIn {
    readonly standIn = true
}
class ItemView extends StandIn {}
class FuzzySuggestModal extends StandIn {}
class AbstractInputSuggest extends StandIn {}
class Menu extends StandIn {}
function setIcon(): void {}

/** A folder of the vault, for the check `instanceof TFolder` of the plugin. */
class TFolder {
    constructor(readonly path: string) {}

    get name(): string {
        return this.path.slice(this.path.lastIndexOf('/') + 1)
    }
}

/** A file of the vault, for the check `instanceof TFile` of the plugin (issue 225). */
class TFile {
    constructor(readonly path: string) {}
}

/** A notice of Obsidian: the test keeps its message. */
const notices: string[] = []
class Notice {
    constructor(readonly message: string) {
        notices.push(message)
    }

    hide(): void {
        notices.splice(notices.indexOf(this.message), 1)
    }
}
for (const name of [...REGISTRATIONS, 'register'] as const) {
    Object.defineProperty(Plugin.prototype, name, {
        value: (first: unknown) => {
            calls.push(name)
            registered.set(name, [...(registered.get(name) ?? []), first])
            return name === 'addStatusBarItem' ? statusBar : undefined
        }
    })
}

let outDir: string | undefined
let exitCode = -1

function outputPath(): string {
    if (outDir === undefined) {
        throw new Error('the output folder does not exist')
    }
    return outDir
}

/** The module `obsidian` of the bundle: the stand-ins of the test. */
async function mockObsidian(): Promise<void> {
    await mock.module('obsidian', () => ({
        AbstractInputSuggest,
        FuzzySuggestModal,
        ItemView,
        Menu,
        Modal,
        Notice,
        Plugin,
        PluginSettingTab,
        Setting,
        TFile,
        TFolder,
        setIcon,
        normalizePath: (path: string) => path
    }))
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

beforeAll(async () => {
    const cache = join(PLUGIN, '.cache')
    await mkdir(cache, { recursive: true })
    outDir = await mkdtemp(join(cache, 'build-spec-'))
    const child = Bun.spawn(['bun', 'run', 'build', '--outdir', outDir], {
        cwd: PLUGIN,
        stdout: 'ignore',
        stderr: 'ignore'
    })
    exitCode = await child.exited
}, 120_000)

afterAll(async () => {
    // Remove only a folder that this test made.
    if (outDir !== undefined) {
        await rm(outDir, { recursive: true, force: true })
    }
})

describe('build of the plugin', () => {
    test('completes', () => {
        expect(exitCode).toBe(0)
    })

    test('writes the three files that Obsidian reads', async () => {
        expect((await readdir(outputPath())).sort()).toEqual([
            'main.js',
            'manifest.json',
            'styles.css'
        ])
    })

    test('names the plugin as the command line program, for desktop only', async () => {
        const manifest: unknown = await Bun.file(join(outputPath(), 'manifest.json')).json()
        expect(manifest).toMatchObject({ id: 'dsebastien-vault-publish', isDesktopOnly: true })
    })

    test('leaves the modules of Obsidian out of the bundle', async () => {
        const bundle = await Bun.file(join(outputPath(), 'main.js')).text()
        expect(bundle).toContain('require("obsidian")')
    })
})

describe('the built plugin', () => {
    test('loads with its publication center, runs no check, and records the renames in the journal of the device', async () => {
        await mockObsidian()
        const loaded: unknown = createRequire(import.meta.url)(join(outputPath(), 'main.js'))
        const Loaded = isRecord(loaded) ? loaded['default'] : undefined
        if (typeof Loaded !== 'function') {
            throw new Error('the bundle has no default export')
        }
        // A vault of Obsidian in memory: its files, its events and the local storage.
        const files = new Map<string, string>()
        const listeners = new Map<string, (...values: unknown[]) => void>()
        const workspaceListeners = new Map<string, (...values: unknown[]) => void>()
        const layoutReady: (() => void)[] = []
        const storage = new Map<string, unknown>()
        // The MCP server of the plugin (issue 41) starts at the load: on a
        // free port, never on the port of the author.
        const port = await new Promise<number>((resolve) => {
            const probe = createServer()
            probe.listen(0, '127.0.0.1', () => {
                const address = probe.address()
                probe.close(() => {
                    resolve(typeof address === 'object' && address !== null ? address.port : 0)
                })
            })
        })
        storage.set('dsebastien-vault-publish-mcp', { enabled: true, port })
        const secrets = new Map<string, string>()
        let asked = 0
        const app = {
            vault: {
                configDir: '.obsidian',
                adapter: {
                    exists: (path: string) =>
                        Promise.resolve(files.has(path) || path.endsWith('/renames')),
                    mkdir: () => Promise.resolve(),
                    readBinary: (path: string) =>
                        Promise.resolve(new TextEncoder().encode(files.get(path) ?? '').buffer),
                    write: (path: string, data: string) => {
                        files.set(path, data)
                        return Promise.resolve()
                    },
                    append: (path: string, data: string) => {
                        files.set(path, (files.get(path) ?? '') + data)
                        return Promise.resolve()
                    }
                },
                getFileByPath: () => null,
                getMarkdownFiles: () => [],
                on: (name: string, listener: (...values: unknown[]) => void) => {
                    listeners.set(name, listener)
                    return { name }
                }
            },
            workspace: {
                on: (name: string, listener: (...values: unknown[]) => void) => {
                    workspaceListeners.set(name, listener)
                    return { name }
                },
                getActiveFile: () => ({ path: 'Notes/Alpha.md' }),
                // The edits count from the moment that the layout is ready.
                onLayoutReady: (callback: () => void) => {
                    layoutReady.push(callback)
                }
            },
            // The properties of a note, for the menu that excludes it (issue 225).
            metadataCache: { getFileCache: () => null },
            // A check would ask the Starter Kit: the load must not.
            get plugins() {
                asked += 1
                return { plugins: {} }
            },
            loadLocalStorage: (key: string) => storage.get(key) ?? null,
            saveLocalStorage: (key: string, data: unknown) => storage.set(key, data),
            secretStorage: {
                getSecret: (id: string) => secrets.get(id) ?? null,
                setSecret: (id: string, secret: string) => secrets.set(id, secret)
            }
        }

        const plugin: unknown = Reflect.construct(Loaded, [
            app,
            { id: 'dsebastien-vault-publish', version: '0.0.0' }
        ])
        expect(plugin).toBeInstanceOf(Plugin)
        if (!isRecord(plugin) || typeof plugin['onload'] !== 'function') {
            throw new Error('the plugin has no onload method')
        }
        await Reflect.apply(plugin['onload'], plugin, [])

        const count = (name: string): number => calls.filter((call) => call === name).length
        expect(count('registerView')).toBe(1)
        expect(registered.get('registerView')).toEqual(['dsebastien-vault-publish-center'])
        expect(count('addCommand')).toBe(13)
        expect(
            (registered.get('addCommand') ?? []).map((command) =>
                isRecord(command) ? command['id'] : undefined
            )
        ).toEqual([
            'open-publication-center',
            'check-for-changes',
            'full-check',
            'remove-open-note',
            'copy-live-address',
            'update-stats',
            'deploy-again',
            'remove-lock',
            'show-measures',
            'never-publish-open-note',
            'publish-open-note-again',
            'show-never-published-notes',
            'show-never-published-folders'
        ])
        expect(count('addSettingTab')).toBe(1)
        // The item of the open note, and the item of the publication that runs (issue 231).
        expect(count('addStatusBarItem')).toBe(2)
        expect(count('addRibbonIcon')).toBe(1)
        expect(count('loadData') + count('saveData')).toBe(0)
        // Obsidian reports every file as made while it loads the vault: the
        // listeners of the edits wait for the layout (a delete only forgets a path).
        expect([...listeners.keys()]).toEqual(['rename', 'delete'])
        for (const callback of layoutReady) {
            callback()
        }
        expect([...listeners.keys()].sort()).toEqual(['create', 'delete', 'modify', 'rename'])
        expect([...workspaceListeners.keys()].sort()).toEqual([
            'file-menu',
            'file-open',
            'files-menu'
        ])
        // The menu of a folder of the file explorer (issue 207): "Never publish
        // this folder…" for a folder, nothing for a note or the top of the vault.
        const menuOf = (file: unknown) => folderMenu(workspaceListeners.get('file-menu'), file)
        expect(menuOf(new TFolder('Area/Sheds'))).toEqual([
            { title: 'Never publish this folder…', disabled: false }
        ])
        expect(menuOf({ path: 'Notes/Alpha.md' })).toEqual([])
        // A note or a canvas of the file explorer, a tab and a selection (issue 225).
        expect(menuOf(new TFile('Notes/Alpha.md'))).toEqual([
            { title: 'Never publish this note', disabled: false }
        ])
        expect(menuOf(new TFile('Boards/One.canvas'))).toEqual([
            { title: 'Never publish this canvas', disabled: false }
        ])
        expect(menuOf(new TFile('Notes/Image.png'))).toEqual([])
        // The menu of a tab: the same event, with the source of the tab header.
        expect(
            folderMenu(
                workspaceListeners.get('file-menu'),
                new TFile('Notes/Alpha.md'),
                'tab-header'
            )
        ).toEqual([{ title: 'Never publish this note', disabled: false }])
        // The commands of the open note: one is offered for a note that is not excluded.
        const offered = (id: string): unknown => {
            const command = (registered.get('addCommand') ?? []).find(
                (one) => isRecord(one) && one['id'] === id
            )
            const check = isRecord(command) ? command['checkCallback'] : undefined
            return typeof check === 'function' ? Reflect.apply(check, command, [true]) : undefined
        }
        expect(offered('never-publish-open-note')).toBe(true)
        expect(offered('publish-open-note-again')).toBe(false)
        const several = folderMenu(workspaceListeners.get('files-menu'), [
            new TFile('Notes/Alpha.md'),
            new TFile('Notes/Beta.md')
        ])
        expect(several).toEqual([{ title: 'Never publish these notes', disabled: false }])
        expect(menuOf(new TFolder('/'))).toEqual([])
        // Registered with the plugin, so the unload removes it.
        expect(registered.get('registerEvent')).toContainEqual({ name: 'file-menu' })
        // No check at the start of Obsidian (R67, PERF-06): the state of the
        // open note is unknown until the first check.
        expect(asked).toBe(0)
        expect(statusBar.texts).toEqual(['State unknown'])
        listeners.get('rename')?.({ path: 'Notes/Alpha.md' }, 'Alpha.md')
        listeners.get('rename')?.(new TFolder('Area'), 'Folder')
        await Bun.sleep(20)
        const journal = storage.get('dsebastien-vault-publish-journal')
        expect(journal).toMatch(/^[0-9a-f]{16}\.jsonl$/u)
        const text = files.get(
            `.obsidian/plugins/dsebastien-vault-publish/renames/${String(journal)}`
        )
        expect(
            text
                ?.split('\n')
                .filter((line) => line !== '')
                .map((line) => {
                    const { from, kind, to } = JSON.parse(line) as Record<string, string>
                    return [from, kind, to]
                })
        ).toEqual([
            ['Alpha.md', 'note', 'Notes/Alpha.md'],
            ['Folder', 'folder', 'Area']
        ])
        expect(notices).toEqual([])

        // The MCP server answers with the key that the load made, and the
        // unload stops it.
        const key = secrets.get('dsebastien-vault-publish-mcp-key')
        expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/)
        const ping = (): Promise<Response> =>
            fetch(`http://127.0.0.1:${String(port)}/mcp`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${String(key)}`
                },
                body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
            })
        let answer = await ping().catch(() => undefined)
        for (let tries = 0; answer === undefined && tries < 50; tries++) {
            await Bun.sleep(20)
            answer = await ping().catch(() => undefined)
        }
        expect(answer?.status).toBe(200)
        expect(await answer?.json()).toEqual({ jsonrpc: '2.0', id: 1, result: {} })
        if (typeof plugin['onunload'] !== 'function') {
            throw new Error('the plugin has no onunload method')
        }
        Reflect.apply(plugin['onunload'], plugin, [])
        await Bun.sleep(50)
        expect(await ping().catch(() => 'stopped')).toBe('stopped')
    })

    test('the settings tab turns the MCP server off and on, moves its port, makes a new key, and an agent status gives no notice (issue 107)', async () => {
        const Loaded = (
            createRequire(import.meta.url)(join(outputPath(), 'main.js')) as {
                default: new (app: unknown, manifest: unknown) => Record<string, unknown>
            }
        ).default
        // The default port of the vault comes from its .env file (issue 107).
        const [vaultPort, otherPort] = [await freePort(), await freePort()]
        const vault = await mkdtemp(join(outputPath(), 'settings-vault-'))
        await writeFile(join(vault, '.env'), `VAULT_PUBLISH_MCP_PORT=${String(vaultPort)}\n`)
        const storage = new Map<string, unknown>()
        const secrets = new Map<string, string>()
        const app = {
            vault: {
                configDir: '.obsidian',
                adapter: {
                    getBasePath: () => vault,
                    exists: () => Promise.resolve(false),
                    mkdir: () => Promise.resolve(),
                    write: () => Promise.resolve(),
                    append: () => Promise.resolve()
                },
                on: (name: string) => ({ name })
            },
            workspace: {
                on: (name: string) => ({ name }),
                getActiveFile: () => null,
                onLayoutReady: () => undefined
            },
            plugins: { plugins: {} },
            loadLocalStorage: (key: string) => storage.get(key) ?? null,
            saveLocalStorage: (key: string, data: unknown) => storage.set(key, data),
            secretStorage: {
                getSecret: (id: string) => secrets.get(id) ?? null,
                setSecret: (id: string, secret: string) => secrets.set(id, secret)
            }
        }
        const plugin = new Loaded(app, { id: 'dsebastien-vault-publish', version: '0.0.0' })
        await Reflect.apply(plugin['onload'] as () => Promise<void>, plugin, [])
        const call = (port: number, body: unknown, key = secrets.get(MCP_KEY)) =>
            fetch(`http://127.0.0.1:${String(port)}/mcp`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${String(key)}`
                },
                body: JSON.stringify(body)
            })
                .then((answer) => answer.status)
                .catch(() => 'closed')
        const ping = { jsonrpc: '2.0', id: 1, method: 'ping' }
        /** The status of a ping once the server settled, after a restart. */
        const settled = async (port: number, expected: number | string): Promise<unknown> => {
            let status = await call(port, ping)
            for (let tries = 0; status !== expected && tries < 100; tries++) {
                await Bun.sleep(20)
                status = await call(port, ping)
            }
            return status
        }
        try {
            expect(await settled(vaultPort, 200)).toBe(200)
            const tab = registered.get('addSettingTab')?.at(-1) as { display: () => void }
            rows.length = 0
            tab.display()
            const row = (name: string): Setting => {
                const found = rows.find((one) => one.name === name)
                if (found === undefined) {
                    throw new Error(`no row ${name}`)
                }
                return found
            }
            const button = (one: Setting, text: string): StandInControl => {
                const found = one.controls.find((control) => control.text === text)
                if (found === undefined) {
                    throw new Error(`no button ${text}`)
                }
                return found
            }
            const [toggle] = row('Run the MCP server').controls
            const [portText] = row('Port').controls

            // The number of actions that the Log tab keeps (issue 245): kept when the field is left.
            const [kept] = row('Actions kept in the log').controls
            expect(kept?.inputEl.attributes.get('aria-label')).toBe('Actions kept in the log')
            kept?.setValue('120')
            expect(storage.get('dsebastien-vault-publish-device')).toBeUndefined()
            kept?.inputEl.listeners.get('change')?.()
            expect(storage.get('dsebastien-vault-publish-device')).toMatchObject({
                logGroups: '120'
            })

            toggle?.changed?.(false as never)
            expect(await settled(vaultPort, 'closed')).toBe('closed')
            toggle?.changed?.(true as never)
            expect(await settled(vaultPort, 200)).toBe(200)
            // The toggle keeps no port: the port of the vault stays its default.
            expect(storage.get('dsebastien-vault-publish-mcp')).toEqual({ enabled: true })

            portText?.changed?.(String(otherPort) as never)
            button(row('Port'), 'Apply').clicked?.()
            expect(await settled(otherPort, 200)).toBe(200)
            expect(await call(vaultPort, ping)).toBe('closed')
            expect(storage.get('dsebastien-vault-publish-mcp')).toEqual({
                enabled: true,
                port: otherPort
            })

            const oldKey = secrets.get(MCP_KEY)
            button(row('Key'), 'Make a new key').clicked?.()
            // The dialog of the confirmation: its button makes the key.
            button(rows.at(-1) ?? row('Key'), 'Make a new key').clicked?.()
            expect(secrets.get(MCP_KEY)).not.toBe(oldKey)
            expect(await call(otherPort, ping, oldKey)).toBe(401)
            expect(await call(otherPort, ping)).toBe(200)
            expect(notices).toEqual(['Vault Publish: the MCP server has a new key'])

            // A call of an agent that only reads gives no notice, also when it fails.
            notices.length = 0
            expect(
                await call(otherPort, {
                    jsonrpc: '2.0',
                    id: 2,
                    method: 'tools/call',
                    params: { name: 'status' }
                })
            ).toBe(200)
            expect(notices).toEqual([])
        } finally {
            Reflect.apply(plugin['onunload'] as () => void, plugin, [])
            await Bun.sleep(50)
        }
    })
})

describe('the menu of a folder of the file explorer (issue 207)', () => {
    test('knows the deny list of the copy without a check: a deny for a folder, an allow for an entry, nothing inside an entry', async () => {
        await using stores = await makeTestStores()
        const vault = await copyFixtureVault(stores)
        const copy = await makeContentStoreCopy(stores)
        await mockObsidian()
        const Loaded = (
            createRequire(import.meta.url)(join(outputPath(), 'main.js')) as {
                default: new (app: unknown, manifest: unknown) => Record<string, unknown>
            }
        ).default
        const storage = new Map<string, unknown>([
            [
                'dsebastien-vault-publish-device',
                { contentStore: copy, attachmentStorage: stores.attachmentStorage }
            ],
            ['dsebastien-vault-publish-mcp', { enabled: false }]
        ])
        const workspace = new Map<string, (...values: unknown[]) => void>()
        const layoutReady: (() => void)[] = []
        const app = {
            vault: {
                configDir: '.obsidian',
                adapter: {
                    getBasePath: () => vault,
                    exists: () => Promise.resolve(false),
                    mkdir: () => Promise.resolve(),
                    write: () => Promise.resolve(),
                    append: () => Promise.resolve()
                },
                getMarkdownFiles: () => [],
                on: (name: string) => ({ name })
            },
            workspace: {
                on: (name: string, listener: (...values: unknown[]) => void) => {
                    workspace.set(name, listener)
                    return { name }
                },
                getActiveFile: () => null,
                onLayoutReady: (callback: () => void) => {
                    layoutReady.push(callback)
                }
            },
            plugins: { plugins: {} },
            loadLocalStorage: (key: string) => storage.get(key) ?? null,
            saveLocalStorage: (key: string, data: unknown) => storage.set(key, data),
            secretStorage: { getSecret: () => null, setSecret: () => undefined }
        }
        const plugin = new Loaded(app, { id: 'dsebastien-vault-publish', version: '0.0.0' })
        await Reflect.apply(plugin['onload'] as () => Promise<void>, plugin, [])
        try {
            for (const callback of layoutReady) {
                callback()
            }
            const titles = (folder: string): string[] =>
                folderMenu(workspace.get('file-menu'), new TFolder(folder)).map(
                    (item) => item.title
                )
            // The settings of the copy are read when the layout is ready: no check runs.
            let entry = titles('90 Locked Shed')
            for (let tries = 0; entry[0] !== 'Publish this folder again…' && tries < 200; tries++) {
                await Bun.sleep(25)
                entry = titles('90 Locked Shed')
            }
            expect(entry).toEqual(['Publish this folder again…'])
            expect(titles('90 Locked Shed/Attachments')).toEqual([])
            expect(titles('10 Garden')).toEqual(['Never publish this folder…'])
        } finally {
            Reflect.apply(plugin['onunload'] as () => void, plugin, [])
            // The read of the settings ends before the folders go.
            await (plugin['center'] as { knowSettings: () => Promise<void> }).knowSettings()
            await Bun.sleep(100)
        }
    }, 120_000)
})

/** The items that the listener of `file-menu` adds for this file, with their titles and their state. */
function folderMenu(
    listener: ((...values: unknown[]) => void) | undefined,
    file: unknown,
    source = 'file-explorer-context-menu'
): { title: string; disabled: boolean }[] {
    const items: { title: string; disabled: boolean }[] = []
    const menu = {
        addItem(make: (item: unknown) => unknown) {
            const made = { title: '', disabled: false }
            const item = {
                setTitle(title: string) {
                    made.title = title
                    return item
                },
                setIcon: () => item,
                setSection: () => item,
                setDisabled(disabled: boolean) {
                    made.disabled = disabled
                    return item
                },
                onClick: () => item
            }
            make(item)
            items.push(made)
            return menu
        },
        addSeparator: () => menu
    }
    listener?.(menu, file, source)
    return items
}

/** A port that no program holds now. */
function freePort(): Promise<number> {
    return new Promise((resolve) => {
        const probe = createServer()
        probe.listen(0, '127.0.0.1', () => {
            const address = probe.address()
            probe.close(() => {
                resolve(typeof address === 'object' && address !== null ? address.port : 0)
            })
        })
    })
}

const MCP_KEY = 'dsebastien-vault-publish-mcp-key'

// A development build can copy itself into a vault, for a test by hand. The
// template of the author reads the vault from OBSIDIAN_VAULT_LOCATION, which
// names his real vault on his machines. This plugin must never go there by
// accident, so it reads a variable of its own and wants a real vault folder.
describe('development build', () => {
    const ID = 'dsebastien-vault-publish'

    async function developmentBuild(
        name: string,
        environment: Record<string, string>
    ): Promise<{ exitCode: number; vault: string; stderr: string }> {
        const vault = join(outputPath(), name)
        const child = Bun.spawn(
            ['bun', 'scripts/build.ts', '--once', '--outdir', join(outputPath(), `${name}-dist`)],
            {
                cwd: PLUGIN,
                env: {
                    PATH: process.env['PATH'] ?? '',
                    ...Object.fromEntries(
                        Object.entries(environment).map(([key, value]) => [
                            key,
                            value.replace('<vault>', vault)
                        ])
                    )
                },
                stdout: 'ignore',
                stderr: 'pipe'
            }
        )
        const stderr = await new Response(child.stderr).text()
        return { exitCode: await child.exited, vault, stderr }
    }

    test('copies the plugin into the vault that its own variable names', async () => {
        await mkdir(join(outputPath(), 'vault', '.obsidian'), { recursive: true })

        const build = await developmentBuild('vault', { VAULT_PUBLISH_DEV_VAULT: '<vault>' })

        expect(build.exitCode).toBe(0)
        const copied = await readdir(join(build.vault, '.obsidian', 'plugins', ID))
        expect(copied.sort()).toEqual(['.hotreload', 'main.js', 'manifest.json', 'styles.css'])
    }, 120_000)

    test('never follows the variable of the plugin template', async () => {
        await mkdir(join(outputPath(), 'template-vault', '.obsidian'), { recursive: true })

        const build = await developmentBuild('template-vault', {
            OBSIDIAN_VAULT_LOCATION: '<vault>'
        })

        expect(build.exitCode).toBe(0)
        expect(await readdir(join(build.vault, '.obsidian'))).toEqual([])
    }, 120_000)

    test('refuses a folder that is not a vault, and makes nothing in it', async () => {
        await mkdir(join(outputPath(), 'not-a-vault'), { recursive: true })

        const build = await developmentBuild('not-a-vault', { VAULT_PUBLISH_DEV_VAULT: '<vault>' })

        expect(build.exitCode).not.toBe(0)
        expect(build.stderr).toContain('.obsidian')
        expect(await readdir(build.vault)).toEqual([])
    }, 120_000)

    test('refuses a folder that does not exist, and does not make it', async () => {
        const build = await developmentBuild('missing', { VAULT_PUBLISH_DEV_VAULT: '<vault>' })

        expect(build.exitCode).not.toBe(0)
        expect(
            await Bun.file(join(build.vault, '.obsidian', 'plugins', ID, 'main.js')).exists()
        ).toBe(false)
    }, 120_000)
})
