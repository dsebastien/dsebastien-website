import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'
import type { Stats } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import {
    getAllTags,
    MarkdownView,
    Modal,
    normalizePath,
    Notice,
    Plugin,
    PluginSettingTab,
    Setting,
    setIcon,
    TFile,
    TFolder
} from 'obsidian'
import type { App, Menu, TAbstractFile, WorkspaceLeaf } from 'obsidian'
import { folderRemovals, removalsOf, setRemovals, toggleRemoval } from '../publishing/center.ts'
import { folderKeepTitle, folderRemovalTitle } from '../publishing/folder-tree.ts'
import { isCanvasFile } from '../publishing/canvas.ts'
import { STATE_PROPERTY } from '../publishing/clean.ts'
import { hasFalseForm, ignoredByProperties } from '../publishing/guards.ts'
import type { NoteStateKind } from '../publishing/center.ts'
import { runDeploy, succeeded } from '../publishing/deploy.ts'
import type { DeployReport } from '../publishing/deploy.ts'
import type { VaultEntry } from '../publishing/ports.ts'
import {
    gitEnvironment,
    lockHolderOf,
    processRuns,
    pullContentStore,
    SYSTEM,
    THIS_LOAD,
    vaultSealSource
} from '../publishing/node/device.ts'
import { JOURNAL_FOLDER } from '../publishing/renames.ts'
import {
    addressOf,
    DEPLOY_FAILED,
    deployNotSetText,
    deployText,
    exclusionTitle,
    folderMenuTitle,
    noticeOf,
    PublicationCenter,
    REPORT_LINK
} from './center.ts'
import type { FileStat, PropertyWrite } from './center.ts'
import { editorWrites, rereadFromDisk, saveUnsavedEditors } from './editor-writes.ts'
import { isolateNames, lockState, noticeWithLink } from './messages.ts'
import { obsidianLinks } from './note-links.ts'
import { noteTarget, vaultPathOf, writePathOf } from './note-paths.ts'
import { addCopyButton } from './copy.ts'
import { childProcess, deploySettingsOf, deployFiles } from './deploy.ts'
import { onlineNotice, progressStatusText } from '../publishing/progress-view.ts'
import { destinationOf } from './destination.ts'
import { Measures } from './measures.ts'
import { LocalMcpServer, MCP_HOST } from './mcp-server.ts'
import { journalName, RenameRecorder } from './rename-journal.ts'
import {
    claudeCommandOf,
    deviceOf,
    isPort,
    keyOf,
    DEFAULT_MCP_PORT,
    loadMcpSettings,
    loadRefreshOwed,
    loadSettings,
    MCP_KEY_SECRET,
    mcpPortOfVault,
    newKey,
    pullOptionsOf,
    saveMcpEnabled,
    saveMcpSettings,
    saveRefreshOwed,
    saveSettings
} from './settings.ts'
import type { DeviceSettings } from './settings.ts'
import { keptGroupsOf } from './log-history.ts'
import { serializerLists } from './serializer.ts'
import { STARTER_KIT_ID, starterKitNoteTypes } from './starter-kit.ts'
import type { PluginHost } from './starter-kit.ts'
import { STATS_FILE } from './stats.ts'
import type { StatsSource } from './stats.ts'
import {
    confirmExclusion,
    confirmFolderRemoval,
    confirmSetting,
    NeverPublishedModal,
    PublicationCenterView,
    VIEW_TYPE
} from './view.ts'

/**
 * The Obsidian plugin of the publishing tool.
 *
 * It is a face of the tool (MOD-16 of the spec): a thin layer over the
 * publishing logic in `src/publishing/`, which never imports Obsidian. No rule
 * of the publishing logic lives here.
 */

/** The icon of each state of the open note: a state never shows by its color alone (C10). */
const STATE_ICONS: Record<NoteStateKind, string> = {
    unknown: 'help-circle',
    unchecked: 'help-circle',
    live: 'globe',
    changed: 'pencil',
    technical: 'refresh-cw',
    moved: 'move-right',
    movedEdited: 'move-right',
    older: 'history',
    new: 'circle',
    unpublish: 'minus-circle',
    forced: 'shield-alert',
    excluded: 'lock'
}

/** The difference of time between Obsidian and the disk above which a note changed with no event (issue 260). */
const MISSED_TIME = 2000

/** The folder of the vault on this desktop: the logic reads the vault as files (TOOL-01: desktop only). */
function vaultFolder(app: App): string {
    const adapter: unknown = app.vault.adapter
    const getBasePath =
        typeof adapter === 'object' && adapter !== null
            ? (adapter as { getBasePath?: unknown }).getBasePath
            : undefined
    if (typeof getBasePath !== 'function') {
        throw new Error('Vault Publish needs a vault in a folder of this computer')
    }
    const folder: unknown = getBasePath.call(adapter)
    if (typeof folder !== 'string') {
        throw new Error('Vault Publish needs a vault in a folder of this computer')
    }
    return folder
}

/** A notice whose names are isolated from the text around them (issue 106). */
function notify(text: string): void {
    new Notice(isolateNames(text))
}

/** True for a note, and for a canvas, which the publication center lists as a note (issue 164). */
function isNote(file: TAbstractFile): boolean {
    return !(file instanceof TFolder) && isPublishable(file.path)
}

function isPublishable(path: string): boolean {
    return path.endsWith('.md') || isCanvasFile(path)
}

/** Random bytes of the system, for the key of the MCP server. */
function randomBytes(size: number): Uint8Array {
    return crypto.getRandomValues(new Uint8Array(size))
}

export class VaultPublishPlugin extends Plugin {
    readonly measures = new Measures()
    center!: PublicationCenter
    #openStart: number | undefined
    #mcp: LocalMcpServer | undefined
    #restarting: Promise<void> = Promise.resolve()
    /** What the MCP server does now, for the settings tab. */
    mcpState = 'off'
    /** The port of the MCP server when the device keeps none: the port of the vault (issue 107). */
    vaultMcpPort = DEFAULT_MCP_PORT

    override onload(): void {
        const started = performance.now()
        // The rename journal of this device (PUB-60, decision R66): each
        // rename that Obsidian reports, so that the next publication keeps the
        // old URL as a redirect.
        const random = (): Uint8Array => crypto.getRandomValues(new Uint8Array(8))
        const recorder = new RenameRecorder(
            this.app.vault.adapter,
            `${this.app.vault.configDir}/${JOURNAL_FOLDER}`,
            journalName(this.app, random),
            // A journal that lost lines that this device wrote gets a new name (issue 105).
            { storage: this.app, random }
        )
        // The refresh of the frozen lists before a plan (PUB-35, R71), made once
        // (review of issue 231): a face made at each device would forget an
        // earlier call that still runs (issue 151).
        const lists = serializerLists(this.app as unknown as PluginHost, normalizePath)
        // The length of each git command of the content store, for the timing table of a write (issue 231).
        const gitSteps: { step: string; ms: number }[] = []
        this.center = new PublicationCenter({
            // The one reading of "excluded" for a note: its properties in the metadata cache (issue 225).
            noteProperties: (path) => {
                const file = this.#fileOf(path)
                return file === null
                    ? undefined
                    : this.app.metadataCache.getFileCache(file)?.frontmatter
            },
            device: () =>
                deviceOf(
                    loadSettings(this.app),
                    vaultFolder(this.app),
                    // `app.plugins` is not in the API of Obsidian: the face
                    // checks every step of it (starter-kit.ts).
                    starterKitNoteTypes(this.app as unknown as PluginHost),
                    // The refresh of the frozen lists before a plan (PUB-35, R71).
                    // One face for the life of the plugin: it keeps the call
                    // that still runs, so a new refresh waits for it (issue 151).
                    lists,
                    // The writes into the notes, as edits of Obsidian (issue 106).
                    (vault) =>
                        editorWrites(vault, {
                            getFileByPath: (path) => this.#fileOf(path),
                            saveOpenEditors: (file) => this.#saveOpenEditors(file),
                            process: (file, change) => this.app.vault.process(file, change)
                        }),
                    (step, ms) => {
                        gitSteps.push({ step, ms })
                    }
                ),
            timings: { take: () => gitSteps.splice(0) },
            // The history of the Log tab, in the local storage of this device (issue 245).
            history: {
                storage: this.app,
                limit: () => keptGroupsOf(loadSettings(this.app).logGroups)
            },
            deployLimitMinutes: () => {
                const minutes = Number(loadSettings(this.app).deployTimeout.trim())
                return Number.isSafeInteger(minutes) && minutes > 0 ? minutes : 30
            },
            // The size and the time of a note, read the same way for an
            // event and for a write of a run (issue 106).
            stat: (path) => this.#statOf(path),
            // The file tree of Obsidian, with no read of the disk (issue 232):
            // the click lists the folders and compares the canvases and the
            // files with the index of facts from it.
            files: {
                // The size and the time only: the time of creation of
                // Obsidian is not the time of change of the file records.
                stat: (path) => {
                    const file = this.#fileOf(path)
                    return file === null
                        ? undefined
                        : { size: file.stat.size, mtime: file.stat.mtime }
                },
                list: (folder) => this.#treeList(folder)
            },
            // The notes whose change on disk Obsidian missed, and their
            // re-read before a check (issue 260).
            missedChanges: {
                list: (keep) => Promise.resolve().then(() => this.#missedChanges(keep)),
                // Just before the call: a file gone from the disk is never reconciled.
                reread: (path) =>
                    rereadFromDisk(path, {
                        onDisk: (file) =>
                            statSync(join(vaultFolder(this.app), file), {
                                throwIfNoEntry: false
                            }) !== undefined,
                        adapter: this.app.vault.adapter
                    })
            },
            // The wait for the metadata cache before the refresh after a run (R84).
            indexed: (written, limit) => this.#indexed(written, limit),
            // The background retry of a check while Obsidian indexes the notes (issue 219).
            later: (ms, run) => {
                const id = window.setTimeout(run, ms)
                return () => {
                    window.clearTimeout(id)
                }
            },
            viewOpen: () => this.app.workspace.getLeavesOfType(VIEW_TYPE).length > 0,
            // The links and the tags of the metadata cache: the refresh after
            // a run asks only the notes whose list can change (R131).
            links: () =>
                obsidianLinks(
                    this.app.metadataCache,
                    (path) => {
                        // A twin has no links that Obsidian knows for sure (issue 114).
                        const target = noteTarget(path, this.center.state.obsidianNames)
                        return target.kind === 'open' ? target.path : undefined
                    },
                    // The tags of the properties and of the text.
                    (metadata) => getAllTags(metadata)
                ),
            // The mark of an owed refresh of the lists, kept across a restart (R131).
            owedRefresh: {
                load: () => loadRefreshOwed(this.app),
                save: (owed) => {
                    saveRefreshOwed(this.app, owed)
                }
            },
            // Where a publication goes, for the view (issue 154).
            destination: () => destinationOf(loadSettings(this.app)),
            pull: (to) =>
                pullContentStore({
                    ...pullOptionsOf(loadSettings(this.app)),
                    ...(to === undefined ? {} : { to })
                }),
            // The deploy of the site after a push (issue 32), as a child
            // process in the clean clone of the site code of this device.
            deploy: (kind, signal) => {
                const settings = loadSettings(this.app)
                const files = deployFiles(settings.contentStore, gitOf(settings))
                return runDeploy(
                    childProcess({
                        programs: [settings.git.trim(), settings.bun.trim()],
                        seal: vaultSealSource(vaultFolder(this.app)),
                        // The deploy writes its progress there, so that a reload of Obsidian keeps it (issue 231).
                        ...(files.progressFile === undefined
                            ? {}
                            : { progressFile: files.progressFile })
                    }),
                    files,
                    deploySettingsOf(settings),
                    kind,
                    process.platform === 'win32',
                    signal
                )
            },
            takedowns: () => {
                const settings = loadSettings(this.app)
                return deployFiles(settings.contentStore, gitOf(settings))
            },
            record: () => deployFiles(loadSettings(this.app).contentStore),
            // The vault statistics (issue 58): `stats.json` in the folder of
            // the plugin, never a note of the vault. Only the next
            // publication seals it into the content store (slice B, R166).
            stats: {
                source: () => this.#statsSource(),
                write: (text) => this.app.vault.adapter.write(this.#statsPath(), text),
                read: async () => {
                    const path = this.#statsPath()
                    return (await this.app.vault.adapter.exists(path))
                        ? await this.app.vault.adapter.read(path)
                        : undefined
                }
            },
            now: () => new Date(),
            deviceName: hostname().replace(/\s+/gu, ' ').trim() || 'unnamed device',
            // The message that the publication started (PERF-04): its plan
            // is the plan of the label.
            started: (label, clickedAt) => {
                new Notice(`Vault Publish: publication started. ${label}`)
                if (clickedAt !== undefined) {
                    requestAnimationFrame(() => {
                        this.measures.record('start', performance.now() - clickedAt)
                    })
                }
            }
        })
        this.registerEvent(
            this.app.vault.on('rename', (file, oldPath) => {
                const kind = file instanceof TFolder ? 'folder' : 'file'
                recorder.record(kind, oldPath, file.path, new Date()).catch((error: unknown) => {
                    // A rename that is not recorded loses its redirect: the
                    // author must know, and can confirm the pairing later.
                    notify(
                        `Vault Publish could not record the rename of "${oldPath}" in its journal: ${error instanceof Error ? error.message : 'it failed'}. At the next publication, confirm the pairing, or pair the two notes by hand.`
                    )
                })
                if (isNote(file)) {
                    // A tick follows its note to the new path (issue 223).
                    const from = this.#eventPath(oldPath)
                    this.center.forgetObsidianPath(oldPath)
                    const to = this.#eventPath(file.path)
                    this.center.noteRenamed(from, to)
                    this.#noteChanged(to)
                }
            })
        )
        this.registerEvent(
            this.app.vault.on('delete', (file) => {
                if (isNote(file)) {
                    this.center.forgetObsidianPath(file.path)
                    // The index of facts forgets the note (issue 232).
                    this.center.noteDeleted(this.#eventPath(file.path))
                }
            })
        )
        // Obsidian reports every file as made while it loads the vault: the
        // edits count from the moment that the layout is ready.
        this.app.workspace.onLayoutReady(() => {
            const changed = (file: TAbstractFile): void => {
                if (isNote(file)) {
                    // With its size and time after the event: an event of a
                    // write of a run is no edit (issue 106).
                    const path = this.#eventPath(file.path)
                    void this.#statOf(path).then((stat) => {
                        this.#noteChanged(path, stat)
                    })
                }
            }
            // The menus of a folder know the deny list before the first check (issue 207).
            void this.center.knowSettings()
            // A note whose property holds a form of false: the guard reads its text, so the menus agree with it (issue 225).
            for (const file of this.app.vault.getMarkdownFiles()) {
                if (hasFalseForm(this.app.metadataCache.getFileCache(file)?.frontmatter)) {
                    void this.center.readGuard(this.#eventPath(file.path))
                }
            }
            this.registerEvent(this.app.vault.on('modify', changed))
            this.registerEvent(this.app.vault.on('create', changed))
            // A deploy that an earlier load started still runs: follow it (issue 231).
            void this.center.resume()
            // A takedown whose deploy did not succeed is tried again (issue
            // 32). The protection says nothing to the author (rule 23): the
            // detail goes to the console only. The deploy waits for the one
            // that the center follows, if one runs.
            void this.center.refreshTakedowns().then((waits) => {
                if (waits) {
                    console.warn(
                        'Vault Publish: a takedown waits for a deploy that succeeds, so the deploy runs again with --takedown'
                    )
                    // A protection of the plugin: no group in the log (issue 245).
                    void this.center.deploy(false, true)
                }
            })
        })

        // The menu of a folder of the file explorer (issue 207): never publish
        // it, or publish it again, through the dialog of the settings of the
        // content store (R114).
        this.registerEvent(
            this.app.workspace.on('file-menu', (menu, file) => {
                // A note or a canvas, in the file explorer or a tab (issue 225).
                if (file instanceof TFile) {
                    this.#exclusionItem(menu, [file])
                    return
                }
                if (!(file instanceof TFolder)) {
                    return
                }
                // The deny list of the copy, for the next menu, when no check read it yet.
                void this.center.knowSettings()
                const choice = this.center.folderChoice(file.path)
                if (choice === undefined) {
                    return
                }
                menu.addItem((item) =>
                    item
                        .setTitle(folderMenuTitle(choice))
                        .setIcon(choice.action === 'deny' ? 'folder-x' : 'folder-check')
                        .setDisabled(!choice.enabled)
                        .onClick(() => {
                            confirmSetting(this.app, this.center, this.center.reviewFolder(choice))
                        })
                )
                // The removal of the published notes of the folder (issue 235),
                // from the lists of the last check: a mark per note, after a
                // confirmation; nothing leaves the site before Publish.
                const { queue, choices } = this.center.state
                if (queue === undefined) {
                    return
                }
                const { unmarked, marked } = folderRemovals(queue, choices, file.path)
                if (unmarked.length > 0) {
                    menu.addItem((item) =>
                        item
                            .setTitle(folderRemovalTitle(unmarked.length))
                            .setIcon('trash-2')
                            .onClick(() => {
                                confirmFolderRemoval(this.app, this.center, file.path, unmarked)
                            })
                    )
                }
                if (marked.length > 0) {
                    menu.addItem((item) =>
                        item
                            .setTitle(folderKeepTitle(marked.length))
                            .setIcon('undo-2')
                            .onClick(() => {
                                this.center.choose((now, chosen) =>
                                    setRemovals(now, chosen, marked, false)
                                )
                            })
                    )
                }
            })
        )
        // Several selected notes and canvases: one item for the batch (issue 225).
        this.registerEvent(
            this.app.workspace.on('files-menu', (menu, files) => {
                this.#exclusionItem(
                    menu,
                    files.filter((file): file is TFile => file instanceof TFile)
                )
            })
        )
        this.registerView(
            VIEW_TYPE,
            (leaf: WorkspaceLeaf) =>
                new PublicationCenterView(leaf, {
                    center: this.center,
                    measures: this.measures,
                    takeOpenStart: () => {
                        const opened = this.#openStart
                        this.#openStart = undefined
                        return opened
                    },
                    openSettings: () => {
                        this.#openSettings()
                    },
                    confirmUnlock: () => {
                        void this.#confirmUnlock()
                    },
                    confirmState: (head) => {
                        this.#confirmState(head)
                    }
                })
        )
        this.addRibbonIcon('send', 'Open publication center', () => {
            void this.#openView()
        })
        this.#addCommands()
        this.addSettingTab(new DeviceSettingTab(this.app, this))
        this.#addStatusBar()
        this.#addProgressStatus()
        this.#watchRuns()
        this.#watchPauses()
        void this.restartMcp()
        this.measures.record('load', performance.now() - started)
    }

    override onunload(): void {
        // The plugin can unload before its load made the center.
        ;(this.center as PublicationCenter | undefined)?.stopRetries()
        // After the restart that runs, so that no server stays open.
        void this.#restarting.then(() => this.#mcp?.stop())
    }

    /** The key of the MCP server of this device: the first start makes it. */
    mcpKey(): string {
        return keyOf(this.app.secretStorage, randomBytes)
    }

    /** Makes a new key: an agent with the old key is refused from now on. */
    newMcpKey(): string {
        const key = newKey(randomBytes)
        this.app.secretStorage.setSecret(MCP_KEY_SECRET, key)
        return key
    }

    /**
     * Starts the MCP server of the tool with the settings of this device
     * (issue 41, R68), or stops it when they turn it off. A start that fails
     * shows a notice: the rest of the plugin works without the server.
     */
    restartMcp(): Promise<void> {
        // One restart at a time: two quick changes in the settings tab must
        // never leave a first server open.
        this.#restarting = this.#restarting
            .then(() => this.#restartMcp())
            .catch((error: unknown) => {
                this.mcpState = `not started: ${error instanceof Error ? error.message : 'it failed'}`
                new Notice(`Vault Publish: the MCP server is ${this.mcpState}`)
            })
        return this.#restarting
    }

    async #restartMcp(): Promise<void> {
        await this.#mcp?.stop()
        this.#mcp = undefined
        // The default port of this vault: a test vault sets its own in its
        // .env file, so it and the real vault both start (issue 107).
        let envFile: string | undefined
        try {
            envFile = await vaultSealSource(vaultFolder(this.app)).envFile()
        } catch {
            envFile = undefined
        }
        this.vaultMcpPort = mcpPortOfVault(envFile)
        const settings = loadMcpSettings(this.app, this.vaultMcpPort)
        if (!settings.enabled) {
            this.mcpState = 'off'
            return
        }
        // The key exists before the first request.
        this.mcpKey()
        const server = new LocalMcpServer({
            port: settings.port,
            key: () => this.app.secretStorage.getSecret(MCP_KEY_SECRET),
            version: this.manifest.version,
            operations: (call) => this.center.serve(call)
        })
        this.#mcp = server
        try {
            const port = await server.start()
            this.mcpState = `on, at http://${MCP_HOST}:${String(port)}/mcp`
        } catch (error) {
            this.mcpState = `not started: ${error instanceof Error ? error.message : 'it failed'}`
            new Notice(`Vault Publish: the MCP server is ${this.mcpState}`)
        }
    }

    async #openView(path?: string, settings = false, log = false): Promise<void> {
        this.#openStart = performance.now()
        const { workspace } = this.app
        let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0]
        if (leaf === undefined) {
            leaf = workspace.getLeaf('tab')
            await leaf.setViewState({ type: VIEW_TYPE, active: true })
        }
        await workspace.revealLeaf(leaf)
        if (path !== undefined && leaf.view instanceof PublicationCenterView) {
            leaf.view.showNote(path)
        }
        // The settings of the content store, opened and in sight (issue 207).
        if (settings && leaf.view instanceof PublicationCenterView) {
            leaf.view.showSettings()
        }
        // The report of the last run, in the Log tab (issue 265).
        if (log && leaf.view instanceof PublicationCenterView) {
            leaf.view.showLog()
        }
        // The lists show the last check at once, and a new check runs in the
        // background (PERF-01, R67). It is no check of the author: the line of the
        // last run stays until he asks for one (issue 265).
        void this.center.check(false, true)
    }

    #openSettings(): void {
        const settings: unknown = (this.app as unknown as { setting?: unknown }).setting
        const open =
            typeof settings === 'object' && settings !== null
                ? (settings as { open?: unknown; openTabById?: unknown })
                : undefined
        if (typeof open?.open === 'function' && typeof open.openTabById === 'function') {
            open.open.call(settings)
            open.openTabById.call(settings, this.manifest.id)
        } else {
            new Notice('Open the settings of Vault Publish in the settings of Obsidian')
        }
    }

    /** The path of the open file in Obsidian, when it is a note or a canvas. */
    #activePath(): string | undefined {
        const file = this.app.workspace.getActiveFile()
        return file !== null && isPublishable(file.path) ? file.path : undefined
    }

    /**
     * The vault path of the open note at the last check (issue 114): a note
     * whose path Obsidian changes has its path of the scan. None for the
     * Obsidian path of twins: Obsidian can show either file.
     */
    #openNote(): string | undefined {
        const path = this.#activePath()
        return path === undefined ? undefined : vaultPathOf(path, this.center.state.obsidianNames)
    }

    /** True when a guard of the author excludes the note or the canvas of Obsidian (issue 225): the properties of a note as Obsidian holds them, the ignored paths for a canvas. */
    #isExcluded(file: TFile): boolean {
        return this.center.isExcluded(this.#eventPath(file.path))
    }

    /**
     * The item of a menu that excludes the notes and canvases, or publishes
     * them again when each one is excluded (issue 225). A batch excludes the
     * ones that are not, and does not touch the others.
     */
    #exclusionItem(menu: Menu, files: readonly TFile[]): void {
        const found = files.filter((file) => isPublishable(file.path))
        if (found.length === 0) {
            return
        }
        // The ignored paths of the copy, for the next menu, when no check read them yet.
        void this.center.knowSettings()
        const again = found.every((file) => this.#isExcluded(file))
        const action = again ? 'unignore' : 'ignore'
        const paths = found
            .filter((file) => again || !this.#isExcluded(file))
            .map((file) => this.#eventPath(file.path))
        menu.addItem((item) =>
            item
                .setTitle(exclusionTitle(action, paths))
                .setIcon(again ? 'lock-open' : 'lock')
                .setDisabled(this.center.state.activity !== 'idle')
                .onClick(() => {
                    void confirmExclusion(this.app, this.center, action, paths)
                })
        )
    }

    /**
     * The vault path of the note of an event of Obsidian, which names its
     * Obsidian path (issue 114). The Obsidian path of twins stays as it is:
     * an edit of either file marks it, and a plan refuses both (R72).
     */
    #eventPath(path: string): string {
        return vaultPathOf(path, this.center.state.obsidianNames) ?? path
    }

    /**
     * The file of Obsidian for a write into a note of the scan: none for a
     * path that Obsidian changes and for a twin, whose write goes through
     * Node (issue 114).
     */
    #fileOf(path: string): TFile | null {
        const target = writePathOf(path, this.center.state.obsidianNames)
        return target === undefined ? null : this.app.vault.getFileByPath(target)
    }

    #addCommands(): void {
        this.addCommand({
            id: 'open-publication-center',
            name: 'Open publication center',
            callback: () => {
                void this.#openView()
            }
        })
        this.addCommand({
            id: 'check-for-changes',
            name: 'Check for changes',
            callback: () => {
                void this.center.check()
            }
        })
        this.addCommand({
            id: 'full-check',
            name: 'Full check: read every file again',
            callback: () => {
                void this.center.fullCheck()
            }
        })
        // The one removal item (issue 224): the same toggle as "Remove from
        // the site" in the menu of a row. Nothing runs before Publish.
        this.addCommand({
            id: 'remove-open-note',
            name: 'Remove the open note from the site',
            checkCallback: (checking) => {
                const path = this.#openNote()
                const { queue, choices } = this.center.state
                if (
                    path === undefined ||
                    queue === undefined ||
                    toggleRemoval(queue, choices, path) === choices
                ) {
                    return false
                }
                if (!checking) {
                    const ticked = removalsOf(queue, choices).includes(path)
                    this.center.choose((now, chosen) => toggleRemoval(now, chosen, path))
                    notify(
                        ticked
                            ? `"${path}" stays on the site: its removal is unticked.`
                            : `"${path}" leaves the site with the next click on Publish. Run the command again to keep it.`
                    )
                }
                return true
            }
        })
        this.addCommand({
            id: 'copy-live-address',
            name: 'Copy the live address of the open note',
            checkCallback: (checking) => {
                const path = this.#openNote()
                if (path === undefined) {
                    return false
                }
                if (!checking) {
                    void navigator.clipboard.writeText(addressOf(path))
                    new Notice(`Copied ${addressOf(path)}`)
                }
                return true
            }
        })
        // The vault statistics now (issue 58), as after each deploy.
        this.addCommand({
            id: 'update-stats',
            name: 'Update the stats now',
            callback: () => {
                void this.center.updateStats().then((outcome) => {
                    // A run that an action of the author stopped says nothing (rule 23).
                    if (outcome !== 'stopped') {
                        notify(
                            outcome === 'written'
                                ? 'Vault Publish: the stats are up to date.'
                                : 'Vault Publish could not update the stats.'
                        )
                    }
                })
            }
        })
        this.addCommand({
            id: 'deploy-again',
            name: 'Deploy the site again, with no publication',
            callback: () => {
                void this.center.deploy()
            }
        })
        this.addCommand({
            id: 'remove-lock',
            name: 'Remove the lock of this device, after a run that stopped',
            callback: () => {
                void this.#confirmUnlock()
            }
        })
        this.addCommand({
            id: 'show-measures',
            name: 'Show the measures of the publication center',
            callback: () => {
                new MeasuresModal(this.app, this.measures).open()
            }
        })
        // The open note, or canvas: the same action as its menu (issue 225).
        for (const action of ['ignore', 'unignore'] as const) {
            this.addCommand({
                id: action === 'ignore' ? 'never-publish-open-note' : 'publish-open-note-again',
                name:
                    action === 'ignore'
                        ? 'Never publish the open note or canvas'
                        : 'Publish the open note or canvas again',
                checkCallback: (checking) => {
                    const file = this.app.workspace.getActiveFile()
                    if (
                        file === null ||
                        this.center.state.activity !== 'idle' ||
                        !isPublishable(file.path) ||
                        this.#isExcluded(file) !== (action === 'unignore')
                    ) {
                        return false
                    }
                    if (!checking) {
                        void confirmExclusion(this.app, this.center, action, [
                            this.#eventPath(file.path)
                        ])
                    }
                    return true
                }
            })
        }
        this.addCommand({
            id: 'show-never-published-notes',
            name: 'Show the notes that are never published',
            callback: () => {
                // No check: the list comes from the reading that the menus use.
                void this.center.knowSettings().then(() => {
                    new NeverPublishedModal(this.app, this.center, () =>
                        this.app.vault
                            .getMarkdownFiles()
                            .filter((file) =>
                                ignoredByProperties(
                                    this.app.metadataCache.getFileCache(file)?.frontmatter
                                )
                            )
                            .map((file) => this.#eventPath(file.path))
                    ).open()
                })
            }
        })
        this.addCommand({
            id: 'show-never-published-folders',
            name: 'Show the folders that are never published',
            callback: () => {
                void this.#openView(undefined, true)
            }
        })
    }

    /** Updates the status bar item: the state of the open note. */
    #updateStatus: () => void = () => undefined

    /** Saves each open editor of the note with unsaved text: what the author typed reaches the note before a write of the tool. */
    async #saveOpenEditors(file: TFile): Promise<void> {
        const editors = this.app.workspace
            .getLeavesOfType('markdown')
            .map((leaf) => leaf.view)
            .filter((view) => view instanceof MarkdownView)
        await saveUnsavedEditors(editors, file)
    }

    /**
     * Waits until the metadata cache of Obsidian holds the state property of
     * each note as the run left it (`true`, or no property), at most `limit`
     * milliseconds. It gives the paths that it still does not hold. Dataview
     * indexes from the same events; the serializer says itself when its
     * index is still busy.
     */
    async #indexed(written: readonly PropertyWrite[], limit: number): Promise<readonly string[]> {
        // Async: an error of Obsidian becomes a rejection, which the center reports.
        const { metadataCache } = this.app
        const isRead = (one: PropertyWrite): boolean => {
            const file = this.#fileOf(one.path)
            if (file === null) {
                return true
            }
            const value: unknown = metadataCache.getFileCache(file)?.frontmatter?.[STATE_PROPERTY]
            return one.published ? value === true : value === undefined
        }
        let waiting = written.filter((one) => !isRead(one))
        if (waiting.length === 0) {
            return []
        }
        return await new Promise((resolve) => {
            const done = (): void => {
                window.clearTimeout(timer)
                metadataCache.offref(ref)
                resolve(waiting.map((one) => one.path))
            }
            const ref = metadataCache.on('changed', () => {
                waiting = waiting.filter((one) => !isRead(one))
                if (waiting.length === 0) {
                    done()
                }
            })
            const timer = window.setTimeout(done, limit)
        })
    }

    /**
     * What the vault statistics read of Obsidian (issue 58): the files of
     * the vault, the text and the metadata of a note, the API of the
     * Obsidian Starter Kit plugin (found again at each call), git in the
     * folder of the vault, the hidden folders through the adapter, and the
     * folder of the templates of Templater.
     */
    /** The path of `stats.json` in the folder of the plugin (issue 58). */
    #statsPath(): string {
        return normalizePath(
            `${this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`}/${STATS_FILE}`
        )
    }

    #statsSource(): StatsSource {
        const { vault, metadataCache } = this.app
        const plugins = (this.app as unknown as PluginHost).plugins.plugins
        const fileOf = (path: string): TFile => {
            const file = vault.getFileByPath(path)
            if (file === null) {
                throw new Error(`the note "${path}" is no longer in the vault`)
            }
            return file
        }
        const askStarterKit = async (name: string, ...args: unknown[]): Promise<unknown> => {
            const plugin: unknown = plugins[STARTER_KIT_ID]
            const api: unknown =
                typeof plugin === 'object' && plugin !== null
                    ? (plugin as { api?: unknown }).api
                    : undefined
            const call: unknown =
                typeof api === 'object' && api !== null
                    ? (api as Record<string, unknown>)[name]
                    : undefined
            if (typeof call !== 'function') {
                throw new Error(`the Obsidian Starter Kit plugin has no ${name} in its API`)
            }
            return await (call as (...values: unknown[]) => unknown).apply(api, args)
        }
        const folder = vaultFolder(this.app)
        const git = gitOf(loadSettings(this.app))
        return {
            now: () => new Date(),
            entries: () =>
                vault
                    .getAllLoadedFiles()
                    .filter((file) => file.parent !== null)
                    .map((file) =>
                        file instanceof TFile
                            ? {
                                  path: file.path,
                                  folder: false,
                                  size: file.stat.size,
                                  ctime: file.stat.ctime,
                                  mtime: file.stat.mtime
                              }
                            : { path: file.path, folder: true, size: 0, ctime: 0, mtime: 0 }
                    ),
            read: (path) => vault.cachedRead(fileOf(path)),
            metadata: (path) => {
                const file = vault.getFileByPath(path)
                const cache = file === null ? null : metadataCache.getFileCache(file)
                return cache === null
                    ? undefined
                    : {
                          frontmatter: cache.frontmatter,
                          links: (cache.links ?? []).map((link) => link.link),
                          embeds: cache.embeds?.length ?? 0,
                          tasks: (cache.listItems ?? []).filter((item) => item.task !== undefined)
                              .length
                      }
            },
            noteTypes: () => askStarterKit('listNoteTypes'),
            noteTypeStatus: (id) => askStarterKit('getNoteTypeStatus', id),
            recognize: (path) => askStarterKit('recognizeNoteType', path),
            // A stop of the stats stops git too (issue 58).
            git: async (args, signal) =>
                (
                    await runFile(git, [...args], {
                        cwd: folder,
                        env: gitEnvironment(),
                        maxBuffer: 10 * 1024 * 1024,
                        windowsHide: true,
                        ...(signal === undefined ? {} : { signal })
                    })
                ).stdout,
            hiddenFolders: async (path) =>
                (await vault.adapter.exists(path)) ? (await vault.adapter.list(path)).folders : [],
            hiddenExists: (path) => vault.adapter.exists(path),
            templatesFolder: () => {
                const templater: unknown = plugins['templater-obsidian']
                const settings: unknown =
                    typeof templater === 'object' && templater !== null
                        ? (templater as { settings?: unknown }).settings
                        : undefined
                const templates: unknown =
                    typeof settings === 'object' && settings !== null
                        ? (settings as { templates_folder?: unknown }).templates_folder
                        : undefined
                return typeof templates === 'string' ? templates : undefined
            }
        }
    }

    /** The size and the time of the last change of a note, from the adapter of Obsidian. */
    async #statOf(path: string): Promise<FileStat | undefined> {
        try {
            const stat = await this.app.vault.adapter.stat(path)
            return stat === null ? undefined : { size: stat.size, mtime: stat.mtime }
        } catch {
            return undefined
        }
    }

    /**
     * The Markdown files of the vault whose size or time in Obsidian differs
     * from the disk (issue 260): a change that Obsidian missed, such as an
     * edit outside Obsidian that a sync wrote. The time differs by more than
     * `MISSED_TIME`. A file missing on disk, or that cannot be read, is
     * skipped: nothing is deleted. With `keep`, only the files that it keeps
     * get a stat (issue 246: the published notes at a click).
     */
    #missedChanges(keep?: (path: string) => boolean): string[] {
        const folder = vaultFolder(this.app)
        const missed: string[] = []
        for (const file of this.app.vault.getMarkdownFiles()) {
            if (keep !== undefined && !keep(file.path)) {
                continue
            }
            let disk: Stats | undefined
            try {
                disk = statSync(join(folder, file.path), { throwIfNoEntry: false })
            } catch {
                // A file that cannot be read is left to the check.
                continue
            }
            if (
                disk !== undefined &&
                (disk.size !== file.stat.size ||
                    Math.abs(disk.mtimeMs - file.stat.mtime) > MISSED_TIME)
            ) {
                missed.push(file.path)
            }
        }
        return missed
    }

    /**
     * The names of a folder of the vault from the file tree of Obsidian, or
     * `undefined` when Obsidian does not hold it as this vault path: a folder
     * that holds a name that Obsidian changes or a twin is listed from the
     * disk (issue 114).
     */
    #treeList(folder: string): VaultEntry[] | undefined {
        const names = this.center.state.obsidianNames
        const node =
            folder === '' ? this.app.vault.getRoot() : this.app.vault.getFolderByPath(folder)
        if (node === null || (folder !== '' && vaultPathOf(folder, names) !== folder)) {
            return undefined
        }
        const entries: VaultEntry[] = []
        for (const child of node.children) {
            if (
                vaultPathOf(child.path, names) !== child.path ||
                noteTarget(child.path, names).kind !== 'open'
            ) {
                return undefined
            }
            entries.push({ name: child.name, kind: child instanceof TFolder ? 'folder' : 'file' })
        }
        return entries
    }

    /** A note changed in the vault: a mark for the status bar, with no render of the view. */
    #noteChanged(path: string, stat?: FileStat): void {
        this.center.noteChanged(path, stat)
        if (this.#openNote() === path) {
            this.#updateStatus()
        }
    }

    /** The confirmation of the removal of the lock, with whether its process still runs (issue 106). */
    async #confirmUnlock(): Promise<void> {
        const { error } = this.center.state
        const text = await this.center.lockText()
        const holder = lockState(text === undefined ? undefined : lockHolderOf(text), processRuns, {
            host: hostname(),
            system: SYSTEM,
            process: process.pid,
            load: THIS_LOAD
        })
        new ConfirmModal(
            this.app,
            'Remove the lock of this device?',
            isolateNames(
                `${holder} Remove the lock only when no publication runs on this device: not in Obsidian, and not in the command line program. A run that stopped halfway (a crash, Obsidian closed during a run) left it. The next publication or takedown then puts the copy of the content store back.${error === undefined ? '' : ` The last message: ${error}`}`
            ),
            'Remove the lock',
            () => {
                void this.center.unlock()
            }
        ).open()
    }

    /** The confirmation of the state of the content store after a difference (R104). */
    #confirmState(head: string): void {
        const { error } = this.center.state
        new ConfirmModal(
            this.app,
            'Confirm the state of the content store?',
            isolateNames(
                `Confirm only when you made or accept every change that the message names: a confirmation seals this state, and the next plan trusts it. When a change is not yours, take the commits back in the content store instead.${error === undefined ? '' : ` The message: ${error}`}`
            ),
            'Confirm the state',
            () => {
                void this.center.confirmState(head)
            }
        ).open()
    }

    /** The status bar item with the state of the open note (TOOL-23, R67). */
    #addStatusBar(): void {
        const item = this.addStatusBarItem()
        item.addClass('mod-clickable', 'vault-publish-status')
        const update = (): void => {
            const path = this.#openNote()
            item.empty()
            if (path === undefined) {
                item.hide()
                return
            }
            item.show()
            const state = this.center.stateOf(path)
            const icon = item.createSpan({ cls: 'vault-publish-status-icon' })
            setIcon(icon, STATE_ICONS[state.kind])
            item.createSpan({ text: state.label })
            item.setAttribute(
                'aria-label',
                `Vault Publish: ${state.label}. Click to open the publication center.`
            )
        }
        this.registerDomEvent(item, 'click', () => {
            void this.#openView(this.#openNote())
        })
        this.#updateStatus = update
        this.registerEvent(this.app.workspace.on('file-open', update))
        this.register(this.center.subscribe(update))
        update()
    }

    /**
     * The status bar item of a publication that runs (issue 231): the step,
     * its count and the time left; a click opens the center. When the site
     * is online it goes (with one notice, see `#watchRuns`); when something
     * blocks it stays with one plain line until the author opens the center.
     */
    #addProgressStatus(): void {
        const item = this.addStatusBarItem()
        item.addClass('mod-clickable', 'vault-publish-progress-status')
        let shown = false
        const update = (): void => {
            const { deployment, deployProgress, attention, step } = this.center.state
            // Read only when something blocked: nothing else needs the leaves.
            const open =
                attention !== undefined && this.app.workspace.getLeavesOfType(VIEW_TYPE).length > 0
            if (open) {
                this.center.acknowledge()
                return
            }
            // The step of the run, its own text each (issue 232): the text ends with the run.
            const text = progressStatusText({
                deploying: deployment?.running === true,
                view: deployProgress,
                step,
                blocked: attention !== undefined
            })
            if (text === undefined) {
                if (shown) {
                    item.empty()
                    item.hide()
                    shown = false
                }
                return
            }
            item.empty()
            shown = true
            item.show()
            item.createSpan({ text })
            item.setAttribute(
                'aria-label',
                `Vault Publish: ${text}. Click to open the publication center.`
            )
        }
        this.registerDomEvent(item, 'click', () => {
            void this.#openView()
        })
        this.register(this.center.subscribe(update))
        update()
    }

    /**
     * A notice that links to the report of the run (issue 265): the link opens
     * the Log tab. A run with no report, and an error, get the text alone.
     */
    #notifyWithReport(text: string, link: boolean): void {
        const notice = link ? noticeOf(this.center.state, text) : { text, link: false }
        if (!notice.link) {
            notify(text)
            return
        }
        const fragment = noticeWithLink(document, notice.text, REPORT_LINK, () => {
            void this.#openView(undefined, false, true)
        })
        new Notice(fragment)
    }

    /** A notice at the end of a run and of a deploy, also when the view is closed (PERF-11). */
    #watchRuns(): void {
        let before = this.center.state.activity
        let deploying = false
        this.register(
            this.center.subscribe(() => {
                const { deployment } = this.center.state
                // One notice at the end, only when the center is closed: open, it shows the end itself (issue 231).
                if (
                    deploying &&
                    deployment?.running === false &&
                    this.app.workspace.getLeavesOfType(VIEW_TYPE).length === 0
                ) {
                    this.#notifyWithReport(
                        succeeded(deployment.report) && deployment.report.live
                            ? `Vault Publish: ${onlineNotice(deployment.report.url)}`
                            : `Vault Publish: ${deployNotice(deployment.report)}`,
                        true
                    )
                }
                deploying = deployment?.running === true
            })
        )
        this.register(
            this.center.subscribe(() => {
                const { activity, error, outcome } = this.center.state
                if (
                    before !== 'idle' &&
                    before !== 'checking' &&
                    before !== 'answering' &&
                    activity === 'idle'
                ) {
                    this.#notifyWithReport(
                        `Vault Publish: ${error ?? outcome ?? 'done'}`,
                        error === undefined
                    )
                }
                before = activity
            })
        )
    }

    /** The longest pauses of the interface (PERF-05): the long tasks that Chromium reports. */
    #watchPauses(): void {
        if (
            typeof PerformanceObserver === 'undefined' ||
            !PerformanceObserver.supportedEntryTypes.includes('longtask')
        ) {
            return
        }
        const observer = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
                this.measures.record('pause', entry.duration)
            }
        })
        observer.observe({ type: 'longtask', buffered: false })
        this.register(() => {
            observer.disconnect()
        })
    }
}

/** A child process with its output, for git in the vault (the vault statistics, issue 58). */
const runFile = promisify(execFile)

/** The git program of the settings, or `git` of the path of the system. */
function gitOf(settings: DeviceSettings): string {
    return settings.git.trim() === '' ? 'git' : settings.git.trim()
}

/**
 * The text of the notice at the end of a deploy (PUB-42): live, not live
 * yet, failed, or nothing deployed, in plain words (rule 23, issue 224).
 */
function deployNotice(report: DeployReport): string {
    if (succeeded(report) && report.live) {
        return `the site is live at ${report.url ?? 'its host'}`
    }
    return deployText(report) ?? deployNotSetText(report) ?? DEPLOY_FAILED
}

/** The settings of this device (decision R67): kept in the local storage of Obsidian. */
class DeviceSettingTab extends PluginSettingTab {
    constructor(
        app: App,
        private readonly plugin: VaultPublishPlugin
    ) {
        super(app, plugin)
    }

    override display(): void {
        const { containerEl } = this
        containerEl.empty()
        containerEl.createEl('p', {
            text: 'These settings belong to this device only: they stay out of the vault and never travel to another device.'
        })
        const settings = loadSettings(this.app)
        const save = (change: Partial<DeviceSettings>): void => {
            saveSettings(this.app, { ...loadSettings(this.app), ...change })
        }
        new Setting(containerEl)
            .setName('Copy of the content store')
            .setDesc(
                'The absolute path of the git clone of the content store on this device. Its origin is the content store.'
            )
            .addText((text) =>
                text
                    .setPlaceholder('/home/me/content-store')
                    .setValue(settings.contentStore)
                    .onChange((value) => {
                        save({ contentStore: value })
                    })
            )
        new Setting(containerEl)
            .setName('Attachment storage')
            .setDesc(
                'The absolute path of the folder that stands for the object storage of the host, until the hosting slice.'
            )
            .addText((text) =>
                text
                    .setPlaceholder('/home/me/attachments')
                    .setValue(settings.attachmentStorage)
                    .onChange((value) => {
                        save({ attachmentStorage: value })
                    })
            )
        new Setting(containerEl)
            .setName('Git program')
            .setDesc(
                'The absolute path of git, when Obsidian does not find it. Empty for git of the path of the system.'
            )
            .addText((text) =>
                text
                    .setPlaceholder('/usr/bin/git')
                    .setValue(settings.git)
                    .onChange((value) => {
                        save({ git: value })
                    })
            )
        deployRows(this.app, containerEl, save)
        mcpRows(this.plugin, containerEl)
        new Setting(containerEl).setName('Log').setHeading()
        new Setting(containerEl)
            .setName('Actions kept in the log')
            .setDesc(
                'The Log tab of the publication center keeps one group per action, on this device only. From 1 to 500; empty for 50. A lower number removes the oldest groups at once.'
            )
            .addText((text) => {
                text.setPlaceholder('50').setValue(settings.logGroups)
                text.inputEl.setAttribute('aria-label', 'Actions kept in the log')
                // Applied when the field is left or Enter is pressed, never at each key:
                // a number on its way (1 on the way to 100) removes nothing.
                text.inputEl.addEventListener('change', () => {
                    save({ logGroups: text.getValue() })
                    this.plugin.center.logLimitChanged()
                })
            })
        new Setting(containerEl)
            .setName('Check the settings')
            .setDesc('Runs a check of the vault and of the copy with these settings.')
            .addButton((button) =>
                button.setButtonText('Check').onClick(() => {
                    // The result of this check, never an older error: a
                    // check that another activity refuses says so.
                    void this.plugin.center.check(true).then((result) => {
                        notify(
                            `Vault Publish: ${result.refused ?? result.failure ?? this.plugin.center.state.log.at(-1)?.text ?? 'done'}`
                        )
                    })
                })
            )
    }
}

/**
 * The rows of the deploy after a push (issue 32): the site goes live from this
 * machine, from a clean clone of the site code that is kept for deploys.
 */
function deployRows(
    app: App,
    containerEl: HTMLElement,
    save: (change: Partial<DeviceSettings>) => void
): void {
    const settings = loadSettings(app)
    new Setting(containerEl).setName('Deploy after a push').setHeading()
    containerEl.createEl('p', {
        text: 'After each publication, unpublish and takedown, the plugin runs the deploy of the site on this device: bun run deploy in the folder of the site code. The publication is done at the push: a failed deploy never undoes it. Without the folder of the site code or the target file, nothing is deployed.'
    })
    const rows: [string, string, string, keyof DeviceSettings][] = [
        [
            'Folder of the site code',
            'The absolute path of a clean clone of the repository of the site, on its branch main, used only for deploys. The deploy pulls it first. Use the same clone as the command line program of this machine: the lock of the deploys is in it.',
            '/home/me/deploy/dsebastien-website',
            'siteCode'
        ],
        [
            'Target file',
            'The absolute path of the private target file of the deployment (the names of the host). Never in the vault or in the repository.',
            '/home/me/private/deploy-target.json',
            'deployTarget'
        ],
        [
            'Env file',
            'The absolute path of the private env file with the token of the deployment, read with bun --env-file. Empty when the token is in the environment of Obsidian.',
            '/home/me/private/deploy.env',
            'deployEnvFile'
        ],
        [
            'Bun program',
            'The absolute path of bun, when Obsidian does not find it. Empty for bun of the path of the system.',
            '/home/me/.bun/bin/bun',
            'bun'
        ],
        [
            'Time limit of a deploy',
            'In minutes, from 1 to 1440 (24 hours). After it, the deploy stops with the programs that it started, and fails. Empty for 30.',
            '30',
            'deployTimeout'
        ]
    ]
    for (const [name, description, placeholder, key] of rows) {
        new Setting(containerEl)
            .setName(name)
            .setDesc(description)
            .addText((text) =>
                text
                    .setPlaceholder(placeholder)
                    .setValue(settings[key])
                    .onChange((value) => {
                        save({ [key]: value })
                    })
            )
    }
}

/** The rows of the MCP server in the settings tab. */
function mcpRows(plugin: VaultPublishPlugin, containerEl: HTMLElement): void {
    const settings = loadMcpSettings(plugin.app, plugin.vaultMcpPort)
    new Setting(containerEl).setName('MCP server').setHeading()
    containerEl.createEl('p', {
        text: 'An AI assistant on this computer can drive the publishing tool through this server: the same operations as the command line program (status, plan, publish, unpublish, takedown, unlock, guards, deny, allow, ignore, unignore, noindex, index, topic, untopic, raise, deploy). It listens on 127.0.0.1 only and refuses a request without the key of this device.'
    })
    const running = new Setting(containerEl).setName('Run the MCP server')
    const restart = (): void => {
        running.setDesc('It restarts.')
        void plugin.restartMcp().then(() => {
            running.setDesc(`It is ${plugin.mcpState}.`)
        })
    }
    running.setDesc(`It is ${plugin.mcpState}.`).addToggle((toggle) =>
        toggle.setValue(settings.enabled).onChange((enabled) => {
            saveMcpEnabled(plugin.app, enabled)
            restart()
        })
    )
    let port = String(settings.port)
    new Setting(containerEl)
        .setName('Port')
        .setDesc('A port from 1024 to 65535 on 127.0.0.1. Apply restarts the server.')
        .addText((text) =>
            text.setValue(port).onChange((value) => {
                port = value
            })
        )
        .addButton((button) =>
            button.setButtonText('Apply').onClick(() => {
                const value = Number(port.trim())
                if (!isPort(value)) {
                    new Notice(`Vault Publish: "${port}" is not a port from 1024 to 65535`)
                    return
                }
                saveMcpSettings(plugin.app, {
                    ...loadMcpSettings(plugin.app, plugin.vaultMcpPort),
                    port: value
                })
                restart()
            })
        )
    new Setting(containerEl)
        .setName('Key')
        .setDesc(
            'The secret that an agent gives in the header Authorization: Bearer <key>. It stays in the secret storage of Obsidian on this device.'
        )
        .addButton((button) =>
            button.setButtonText('Copy the key').onClick(() => {
                void navigator.clipboard.writeText(plugin.mcpKey())
                new Notice('Copied the key of the MCP server')
            })
        )
        .addButton((button) =>
            button
                .setButtonText('Make a new key')
                .setDestructive()
                .onClick(() => {
                    new ConfirmModal(
                        plugin.app,
                        'Make a new key?',
                        'Every agent that uses the old key is refused from now on. Give the new key to the agents that you use.',
                        'Make a new key',
                        () => {
                            plugin.newMcpKey()
                            new Notice('Vault Publish: the MCP server has a new key')
                        }
                    ).open()
                })
        )
    new Setting(containerEl)
        .setName('Command for Claude Code')
        .setDesc('Adds this server to Claude Code, with the port and the key of this device.')
        .addButton((button) =>
            button.setButtonText('Copy the command').onClick(() => {
                const { port: current } = loadMcpSettings(plugin.app, plugin.vaultMcpPort)
                void navigator.clipboard.writeText(claudeCommandOf(current, plugin.mcpKey()))
                new Notice('Copied the command for Claude Code: it holds the key')
            })
        )
}

/** A question with one button for a step that is hard to take back. */
class ConfirmModal extends Modal {
    constructor(
        app: App,
        private readonly title: string,
        private readonly text: string,
        private readonly action: string,
        private readonly confirm: () => void
    ) {
        super(app)
    }

    override onOpen(): void {
        this.setTitle(this.title)
        this.contentEl.createEl('p', { text: this.text })
        new Setting(this.contentEl)
            .addButton((button) =>
                button.setButtonText('Cancel').onClick(() => {
                    this.close()
                })
            )
            .addButton((button) =>
                button
                    .setButtonText(this.action)
                    .setDestructive()
                    .setCta()
                    .onClick(() => {
                        this.close()
                        this.confirm()
                    })
            )
    }

    override onClose(): void {
        this.contentEl.empty()
    }
}

/** The measures of the budgets by hand (PERF-17), to copy into the checklist. */
class MeasuresModal extends Modal {
    constructor(
        app: App,
        private readonly measures: Measures
    ) {
        super(app)
    }

    override onOpen(): void {
        this.setTitle('Measures of the publication center')
        const text = this.measures.text()
        this.contentEl.createEl('pre', {
            cls: 'vault-publish-measures vault-publish-copyable',
            text
        })
        // The same Copy as the report (issue 196): the text that shows, and a
        // line that says that it is copied, or why not.
        const actions = this.contentEl.createDiv({ cls: 'vault-publish-copy-line' })
        addCopyButton(actions, { what: 'the measures', text: () => text })
    }

    override onClose(): void {
        this.contentEl.empty()
    }
}
