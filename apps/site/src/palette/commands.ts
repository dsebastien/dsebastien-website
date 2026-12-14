import { DESIGNS, type Design } from '../designs.ts'
import { LOCAL_GRAPH_SHORTCUT } from '../graph/shortcut.ts'
import { PROPERTIES_SHORTCUT } from '../properties-panel.ts'
import { READER_SHORTCUT } from '../reader.ts'
import type { InstallOffer } from '../pwa/install.ts'
import { foldedWords } from '../search/folded-words.ts'
import {
    FOLDERS,
    GRAPH,
    HOME,
    LIBRARY,
    markdownOf,
    RECENT_ADDED,
    RECENT_UPDATED,
    SEARCH_PAGE
} from './site-paths.ts'

// The command registry (SRCH-05, SRCH-07, issue 122): the one list of the
// commands of the palette, with the facts of the page that decide which ones
// it offers, and the key of a command that has one. Each command does its
// work through `PageActions`, so a test runs it without a browser. The first
// set: the features that the site has today.

/** The keys of the graph: `g` then `g` (item 147), when the focus is not in a field (`loader.ts`). */
export const GRAPH_KEYS: readonly string[] = ['g', 'g']

/** What the palette knows of the page that it opens on. */
export interface PageFacts {
    /** The canonical URL of the page, when it has one. */
    readonly canonical?: string
    /** The canonical path of the note, on a note page. */
    readonly notePath?: string
    /** The mode of the page, when the page has the switch of the mode. */
    readonly mode?: 'dark' | 'light'
    /** The theme of the page, when the page has the controls of the theme (DES-10): its command is left out. */
    readonly design?: Design
    /** True when the page has the properties panel of a note. */
    readonly properties: boolean
    /** True when the page has the local graph of a note (issue 52). */
    readonly localGraph?: boolean
    /** True on the page of the global graph (issue 52). */
    readonly graph?: boolean
    /** On a note page with the toggle of the reader mode (issue 4, R109): true when the mode is on. */
    readonly reader?: boolean
    /**
     * How the browser can install the site (issue 109, R118): its prompt, or
     * the steps of iOS. With none, the command is left out.
     */
    readonly install?: InstallOffer
}

/** What a command can do on the page. */
export interface PageActions {
    /** Opens a path of the site, in this tab or in a new one. */
    go(path: string, newTab: boolean): void
    /** Writes a text into the clipboard. */
    copy(text: string): Promise<void>
    switchMode(): void
    /** Shows a theme and stores it, as the controls of the theme of the header do. */
    chooseDesign(design: Design): void
    toggleProperties(): void
    /** Turns the reader mode on or off, as its toggle does. */
    toggleReader(): void
    /** Opens the drawer of the folders, as the Folders button of the header does (issue 211). */
    openFolders(): void
    /** Opens or closes the local graph of a note, as its key does (issue 52). */
    toggleLocalGraph(): void
    /** On the graph page: gives the focus to its search, opens its filters, resets its view or shows it full screen. */
    graph(action: 'search' | 'filters' | 'reset' | 'fullscreen'): void
    /** The canonical path of a published note, picked by chance; `undefined` when none could be. */
    randomNote(): Promise<string | undefined>
    /** Installs the site as an app; the steps of iOS come back as a message. */
    install(): Promise<string | undefined>
}

/** A command of the palette. */
export interface Command {
    readonly id: string
    readonly title: string
    /** More words that find the command. */
    readonly keywords: readonly string[]
    /** The key that runs the command outside the palette, when it has one. */
    readonly keys?: readonly string[]
    /**
     * Runs the command. A message keeps the palette open and says it; with
     * no message the palette closes.
     */
    run(actions: PageActions, options: { newTab: boolean }): Promise<string | undefined> | undefined
}

/** A command that opens a path of the site. */
function page(id: string, title: string, path: string, keywords: readonly string[]): Command {
    return {
        id,
        title,
        keywords,
        run: (actions, { newTab }) => {
            actions.go(path, newTab)
            return undefined
        }
    }
}

/** The commands that this page offers, in the order of the palette: the navigation first. */
export function commandsOf(facts: PageFacts): Command[] {
    const commands: Command[] = [
        page('home', 'Go to the home page', HOME, ['start']),
        page('search', 'Go to the search page', SEARCH_PAGE, ['find', 'full', 'text']),
        page('recent-added', 'Go to the notes added recently', RECENT_ADDED, ['new', 'latest']),
        page('recent-updated', 'Go to the notes updated recently', RECENT_UPDATED, [
            'changed',
            'latest'
        ]),
        page('library', 'Go to the library', LIBRARY, ['books', 'media', 'films']),
        // It opens the drawer of the folders (issue 211), as the folders button of the header
        // and the menu button of a phone (issue 252) do; in a new tab it opens the folders page.
        {
            id: 'folders',
            title: 'Open the folders',
            keywords: ['tree', 'browse', 'place'],
            run: (actions, { newTab }) => {
                if (newTab) actions.go(FOLDERS, true)
                else actions.openFolders()
                return undefined
            }
        },
        {
            ...page('graph', 'Open the graph', GRAPH, ['network', 'links', 'map', 'connections']),
            keys: GRAPH_KEYS
        },
        {
            id: 'random',
            title: 'Open a random note',
            keywords: ['chance', 'surprise', 'discover'],
            run: async (actions, { newTab }) => {
                const path = await actions.randomNote()
                if (path === undefined) return 'No note could be picked. Try again.'
                actions.go(path, newTab)
                return undefined
            }
        }
    ]
    if (facts.mode !== undefined) {
        commands.push({
            id: 'mode',
            title: facts.mode === 'dark' ? 'Switch to the light mode' : 'Switch to the dark mode',
            keywords: ['theme', 'dark', 'light', 'colors', 'appearance'],
            run: (actions) => {
                actions.switchMode()
                return undefined
            }
        })
    }
    if (facts.design !== undefined) {
        // Issue 138: a command per theme but the current one, at every size of the screen.
        for (const design of DESIGNS.filter(({ name }) => name !== facts.design)) {
            commands.push({
                id: `theme-${design.name}`,
                title: `Theme: ${design.label}`,
                keywords: ['design', 'look', 'appearance'],
                run: (actions) => {
                    actions.chooseDesign(design.name)
                    return undefined
                }
            })
        }
    }
    const { canonical, notePath } = facts
    if (canonical !== undefined) {
        commands.push({
            id: 'copy-link',
            title: 'Copy the link of this page',
            keywords: ['address', 'url', 'share'],
            run: async (actions) => {
                try {
                    await actions.copy(canonical)
                    return 'The link of the page is copied.'
                } catch {
                    return 'The link could not be copied.'
                }
            }
        })
    }
    if (notePath !== undefined) {
        commands.push(
            page('markdown', 'Open the Markdown of this note', markdownOf(notePath), [
                'md',
                'source',
                'text'
            ])
        )
    }
    if (facts.properties) {
        commands.push({
            id: 'properties',
            title: 'Show or hide the properties of this note',
            keywords: ['metadata', 'tags'],
            keys: [PROPERTIES_SHORTCUT],
            run: (actions) => {
                actions.toggleProperties()
                return undefined
            }
        })
    }
    if (facts.localGraph === true) {
        commands.push({
            id: 'local-graph',
            title: 'Show or hide the local graph of this note',
            keywords: ['network', 'links', 'neighbors', 'connections'],
            keys: [LOCAL_GRAPH_SHORTCUT],
            run: (actions) => {
                actions.toggleLocalGraph()
                return undefined
            }
        })
    }
    if (facts.graph === true) {
        const graphCommand = (
            action: 'search' | 'filters' | 'reset' | 'fullscreen',
            title: string,
            keywords: readonly string[]
        ): Command => ({
            id: `graph-${action}`,
            title,
            keywords,
            run: (actions) => {
                actions.graph(action)
                return undefined
            }
        })
        commands.push(
            graphCommand('search', 'Find a note in the graph', ['search', 'title', 'node']),
            graphCommand('filters', 'Filter the graph', ['types', 'folders', 'families']),
            graphCommand('reset', 'Reset the view of the graph', ['zoom', 'whole', 'fit']),
            graphCommand('fullscreen', 'Show the graph full screen', ['fullscreen'])
        )
    }
    if (facts.reader !== undefined) {
        commands.push({
            id: 'reader',
            title: facts.reader ? 'Turn off the reader mode' : 'Turn on the reader mode',
            keywords: ['read', 'focus', 'distraction', 'font', 'text', 'size', 'width'],
            keys: [READER_SHORTCUT],
            run: (actions) => {
                actions.toggleReader()
                return undefined
            }
        })
    }
    if (facts.install !== undefined) {
        commands.push({
            id: 'install',
            title: 'Install the site as an app',
            keywords: ['pwa', 'app', 'home', 'screen', 'desktop', 'offline'],
            run: (actions) => actions.install()
        })
    }
    return commands
}

/**
 * The commands that a query finds, in the order of the registry: each word
 * of the query starts a word of the title or of a keyword, without accents
 * or case. An empty query finds them all.
 */
export function matchCommands(query: string, commands: readonly Command[]): Command[] {
    const words = foldedWords(query)
    return commands.filter((command) => {
        const own = foldedWords([command.title, ...command.keywords].join(' '))
        return words.every((word) => own.some((part) => part.startsWith(word)))
    })
}
