import { describe, expect, test } from 'bun:test'
import {
    commandsOf,
    matchCommands,
    type Command,
    type PageActions,
    type PageFacts
} from './commands.ts'
import { INSTALL_STEPS } from '../pwa/install.ts'

// The command registry of the palette (SRCH-05, SRCH-07, issue 122): which
// commands a page offers, how a query finds them, and what each one does.

const NOTE: PageFacts = {
    canonical: 'https://notes.dsebastien.net/10+Garden/Rain+barrel',
    notePath: '/10+Garden/Rain+barrel',
    mode: 'dark',
    design: 'aurora',
    properties: true,
    localGraph: true,
    reader: false
}
const PLAIN: PageFacts = { mode: 'light', design: 'signal', properties: false }

/** Actions that record what the commands ask for. */
function recorder(): { actions: PageActions; done: string[] } {
    const done: string[] = []
    return {
        done,
        actions: {
            go: (path, newTab) => done.push(`go ${path}${newTab ? ' (new tab)' : ''}`),
            copy: (text) => {
                done.push(`copy ${text}`)
                return Promise.resolve()
            },
            switchMode: () => done.push('mode'),
            chooseDesign: (design) => done.push(`design ${design}`),
            toggleProperties: () => done.push('properties'),
            toggleReader: () => done.push('reader'),
            openFolders: () => done.push('folders'),
            toggleLocalGraph: () => done.push('local graph'),
            graph: (action) => done.push(`graph ${action}`),
            randomNote: () => Promise.resolve('/20+Library/Seed+catalogue'),
            install: () => {
                done.push('install')
                return Promise.resolve(undefined)
            }
        }
    }
}

describe('the commands of a page', () => {
    test('a note page offers every command, the navigation first', () => {
        expect(commandsOf(NOTE).map((command) => command.id)).toEqual([
            'home',
            'search',
            'recent-added',
            'recent-updated',
            'library',
            'folders',
            'graph',
            'random',
            'mode',
            'theme-signal',
            'copy-link',
            'markdown',
            'properties',
            'local-graph',
            'reader'
        ])
    })

    test('a page that is not a note leaves out the commands of a note', () => {
        expect(commandsOf(PLAIN).map((command) => command.id)).toEqual([
            'home',
            'search',
            'recent-added',
            'recent-updated',
            'library',
            'folders',
            'graph',
            'random',
            'mode',
            'theme-aurora'
        ])
        const bare = commandsOf({ properties: false }).map((command) => command.id)
        expect(bare).not.toContain('mode')
        expect(bare).not.toContain('theme-aurora')
        expect(bare).not.toContain('reader')
        expect(bare).not.toContain('local-graph')
        expect(bare).not.toContain('graph-search')
    })

    // Issue 52 (R115): the graph opens from the palette and with `g` then `g`;
    // a note page shows its local graph with `l`; the graph page has its own commands.
    test('the graph has its commands, with their keys', () => {
        const find = (facts: PageFacts, id: string): Command | undefined =>
            commandsOf(facts).find((command) => command.id === id)
        expect(find(PLAIN, 'graph')?.title).toBe('Open the graph')
        expect(find(PLAIN, 'graph')?.keys).toEqual(['g', 'g'])
        expect(find(NOTE, 'local-graph')?.title).toBe('Show or hide the local graph of this note')
        expect(find(NOTE, 'local-graph')?.keys).toEqual(['l'])
        const graph: PageFacts = { ...PLAIN, graph: true }
        expect(
            commandsOf(graph)
                .filter((command) => command.id.startsWith('graph-'))
                .map((command) => command.title)
        ).toEqual([
            'Find a note in the graph',
            'Filter the graph',
            'Reset the view of the graph',
            'Show the graph full screen'
        ])
        expect(matchCommands('network', commandsOf(NOTE)).map((command) => command.id)).toEqual([
            'graph',
            'local-graph'
        ])
    })

    test('the commands of the graph page do what they say', async () => {
        const { actions, done } = recorder()
        for (const command of commandsOf({ ...PLAIN, graph: true }).filter((command) =>
            command.id.startsWith('graph-')
        )) {
            await command.run(actions, { newTab: false })
        }
        expect(done).toEqual(['graph search', 'graph filters', 'graph reset', 'graph fullscreen'])
    })

    // Issue 4 (R109): the toggle of the reader mode names what it does, with its key.
    test('the toggle of the reader mode names the state that it gives, with its key', () => {
        const reader = (facts: PageFacts): Command | undefined =>
            commandsOf(facts).find((command) => command.id === 'reader')
        expect(reader(NOTE)?.title).toBe('Turn on the reader mode')
        expect(reader({ ...NOTE, reader: true })?.title).toBe('Turn off the reader mode')
        expect(reader(NOTE)?.keys).toEqual(['r'])
        expect(matchCommands('focus', commandsOf(NOTE)).map((command) => command.id)).toEqual([
            'reader'
        ])
    })

    // Issue 138: a command per theme (DES-10), at every size of the screen.
    test('a command per theme names the theme that it gives, but the current theme', () => {
        const titles = (facts: PageFacts): string[] =>
            commandsOf(facts)
                .filter((command) => command.id.startsWith('theme-'))
                .map((command) => command.title)
        expect(titles(NOTE)).toEqual(['Theme: Signal'])
        expect(titles(PLAIN)).toEqual(['Theme: Aurora'])
    })

    test('the switch of the mode names the mode that it gives', () => {
        const title = (facts: PageFacts): string | undefined =>
            commandsOf(facts).find((command) => command.id === 'mode')?.title
        expect(title(NOTE)).toBe('Switch to the light mode')
        expect(title(PLAIN)).toBe('Switch to the dark mode')
    })

    test('a command names its key when it has one', () => {
        const properties = commandsOf(NOTE).find((command) => command.id === 'properties')
        expect(properties?.keys).toEqual(['p'])
    })

    test('each command does what it says', async () => {
        const { actions, done } = recorder()
        const messages: (string | undefined)[] = []
        for (const command of commandsOf(NOTE)) {
            messages.push(await command.run(actions, { newTab: false }))
        }
        expect(done).toEqual([
            'go /',
            'go /-/search',
            'go /-/recent/added',
            'go /-/recent/updated',
            'go /-/library',
            'folders',
            'go /-/graph',
            'go /20+Library/Seed+catalogue',
            'mode',
            'design signal',
            'copy https://notes.dsebastien.net/10+Garden/Rain+barrel',
            'go /-/md/10+Garden/Rain+barrel.md',
            'properties',
            'local graph',
            'reader'
        ])
        // Only the copy keeps the palette open, with a message.
        expect(messages.filter((message) => message !== undefined)).toEqual([
            'The link of the page is copied.'
        ])
    })

    test('a command that opens a page can open it in a new tab', async () => {
        const { actions, done } = recorder()
        await commandsOf(NOTE)
            .find((command) => command.id === 'library')
            ?.run(actions, { newTab: true })
        expect(done).toEqual(['go /-/library (new tab)'])
    })

    test('the folders command opens the drawer of the folders (issue 211): a phone has no button for it', async () => {
        const { actions, done } = recorder()
        const command = commandsOf(PLAIN).find((one) => one.id === 'folders')
        expect(command?.title).toBe('Open the folders')
        await command?.run(actions, { newTab: false })
        expect(done).toEqual(['folders'])
    })

    test('the folders command opens the folders page in a new tab, as the other pages', async () => {
        const { actions, done } = recorder()
        await commandsOf(PLAIN)
            .find((command) => command.id === 'folders')
            ?.run(actions, { newTab: true })
        expect(done).toEqual(['go /-/folders (new tab)'])
    })

    test('a random note that cannot be found and a copy that fails give a message', async () => {
        const { actions } = recorder()
        const failing: PageActions = {
            ...actions,
            randomNote: () => Promise.resolve(undefined),
            copy: () => Promise.reject(new Error('denied'))
        }
        const run = (id: string): Promise<string | undefined> | undefined =>
            commandsOf(NOTE)
                .find((command) => command.id === id)
                ?.run(failing, { newTab: false }) ?? undefined
        expect(await run('random')).toBe('No note could be picked. Try again.')
        expect(await run('copy-link')).toBe('The link could not be copied.')
    })
})

// Issue 109 (R118): no banner; a command, only when the browser can install
// the site, or the two steps of iOS, which has no prompt.
describe('the command that installs the site', () => {
    const installOf = (facts: PageFacts): Command | undefined =>
        commandsOf(facts).find((command) => command.id === 'install')

    test('is there only when the browser can install the site', () => {
        expect(installOf(NOTE)).toBeUndefined()
        expect(installOf(PLAIN)).toBeUndefined()
        for (const install of ['prompt', 'steps'] as const) {
            expect(installOf({ ...PLAIN, install })?.title).toBe('Install the site as an app')
            expect(commandsOf({ ...NOTE, install }).at(-1)?.id).toBe('install')
        }
    })

    test('is found by the words of an app', () => {
        const commands = commandsOf({ ...PLAIN, install: 'prompt' })
        for (const query of ['install', 'app', 'home screen', 'pwa', 'offline']) {
            expect(matchCommands(query, commands).map((command) => command.id)).toContain('install')
        }
    })

    test('asks the browser to install, and says what the action says', async () => {
        const { actions, done } = recorder()
        expect(
            await installOf({ ...PLAIN, install: 'prompt' })?.run(actions, { newTab: false })
        ).toBeUndefined()
        expect(done).toEqual(['install'])
        const steps: PageActions = {
            ...actions,
            install: () => Promise.resolve(INSTALL_STEPS)
        }
        expect(await installOf({ ...PLAIN, install: 'steps' })?.run(steps, { newTab: false })).toBe(
            'To install the site, tap Share (or …, then Share), then Add to Home Screen.'
        )
    })
})

describe('the commands that a query finds', () => {
    const commands = commandsOf(NOTE)
    const ids = (query: string): string[] =>
        matchCommands(query, commands).map((command) => command.id)

    test('an empty query finds every command, in the order of the registry', () => {
        expect(ids('')).toEqual(commands.map((command) => command.id))
        expect(ids('   ')).toEqual(commands.map((command) => command.id))
    })

    test('each word starts a word of the title or of a keyword, without accents or case', () => {
        expect(ids('home')).toEqual(['home'])
        expect(ids('GO HO')).toEqual(['home'])
        expect(ids('dark')).toEqual(['mode'])
        expect(ids('thème')).toEqual(['mode', 'theme-signal'])
        expect(ids('signal')).toEqual(['theme-signal'])
        expect(ids('aurora')).toEqual([])
        expect(ids('appearance')).toEqual(['mode', 'theme-signal'])
        expect(ids('copy')).toEqual(['copy-link'])
        expect(ids('recent')).toEqual(['recent-added', 'recent-updated'])
        expect(ids('md')).toEqual(['markdown'])
    })

    test('a word that starts no word finds nothing', () => {
        expect(ids('compost')).toEqual([])
        expect(ids('home compost')).toEqual([])
    })
})
