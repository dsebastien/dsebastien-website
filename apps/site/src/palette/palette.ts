import { createSearch, type ExcerptPart, type FullTextHit, type Search } from '../search/engine.ts'
import { clock, createSession, limited, type SearchView, type Timer } from '../search/session.ts'
import { siteSources } from '../search/site-sources.ts'
import type { TitleMatch } from '../search/titles.ts'
import {
    commandsOf,
    matchCommands,
    type Command,
    type PageActions,
    type PageFacts
} from './commands.ts'
import { designOf } from '../designs.ts'
import { elementOf, PALETTE_FORM, type PaletteHandle } from './loader.ts'
import { install, installOffer } from '../pwa/install.ts'
import { randomNote } from './random.ts'
import { FULL_TEXT, SEARCH_PAGE, TITLES } from './site-paths.ts'
import { typeFamilyOfLabel } from '../type-labels.ts'

// The command palette (SRCH-05 to SRCH-09, issue 122): one native dialog,
// modal, with a field and a list of results. The search comes first: the
// titles at each key, then the full text when the reader asks for it with its
// row, or when no title matches (the session of the search page,
// `search/session.ts`), then the commands of the registry that the query
// finds. With no query the list holds the last notes opened
// from the palette (issue 279), then the commands; with `>` in front of the
// query, the commands alone.
//
// The field is a combobox and the list a listbox (the ARIA pattern of a
// combobox with a list): the focus stays in the field, and the selected row
// is its active descendant. The arrows move the selection, Enter opens it
// (Ctrl or Cmd with Enter: in a new tab), the pointer selects a row and a
// click opens it. While a press on a row is held, the answers of the search
// wait, so the row stays under the pointer or the finger until the click
// (issue 257). Escape clears the query, then closes; the dialog gives the
// focus back to the element that opened it. On a phone the dialog fills the
// screen, with the field at the top, so the keyboard never hides it, and a
// close button. Every text of a result goes into the page as text.

/** The palette of a page. */
export interface Palette extends PaletteHandle {
    close(): void
}

/** What the tests give in place of the site and the browser. */
export interface PaletteOptions {
    readonly search?: Search
    readonly actions?: PageActions
    readonly timer?: Timer
    /** True when the site says that a note left it; by default a request for its headers. */
    readonly gone?: (path: string) => Promise<boolean>
}

/**
 * The time after the release of a press for its click: a click that does not
 * come by then never comes (a long press, a release off the row), and the
 * answers that waited are drawn (issue 257).
 */
const CLICK_WAIT = 500

/**
 * The time after the answer to a query before its event goes to the analytics
 * (issue 276): a reader who types on sends one search, not one for each part of a word.
 */
const SEARCH_WAIT = 1_000

/** The prefix of a query that asks for the commands alone. */
export const COMMANDS_PREFIX = '>'

type Group = 'recent' | 'titles' | 'text' | 'commands'

const GROUP_LABELS: Readonly<Record<Group, string>> = {
    recent: 'Recent notes',
    titles: 'Titles',
    text: 'In the text',
    commands: 'Commands'
}

/** A row of the list. */
interface Row {
    /** The same row keeps its key from one answer to the next, so the selection stays on it. */
    readonly key: string
    readonly group: Group
    readonly title: string
    readonly badge?: string
    readonly under?: string | undefined
    readonly excerpt?: readonly ExcerptPart[]
    readonly keys?: readonly string[]
    /** True for a row that acts in the palette: it stays open, in this tab. */
    readonly stays?: boolean
    run(newTab: boolean): Promise<string | undefined> | undefined
}

const FIELD_NAME = 'Search the notes or run a command'
/** The key of the row that asks for the full text. */
const TEXT_KEY = 'search the text'
/** The key of the row that opens the search page. */
const ALL_KEY = 'all results'

/** A note that the reader opened from the palette (issue 279): its path, its title and its type. */
type RecentNote = readonly [path: string, title: string, type?: string]

/** The key of the recent notes in the local storage, and how many it keeps. */
const RECENT_KEY = 'palette-recent'
const RECENT_NOTES = 5

/** The recent notes of this browser, the last one first; none when the storage is blocked or broken. */
function readRecent(window: Window | null): RecentNote[] {
    try {
        const stored: unknown = JSON.parse(window?.localStorage.getItem(RECENT_KEY) ?? '[]')
        if (!Array.isArray(stored)) return []
        return stored.filter(
            (note): note is RecentNote =>
                Array.isArray(note) &&
                note.length > 1 &&
                note.every((part) => typeof part === 'string') &&
                // A path of this site only.
                /^\/(?!\/)/u.test(note[0] as string)
        )
    } catch {
        return []
    }
}

/** Keeps the recent notes without the one of a path, and with a note in front when one is given. */
function keepRecent(window: Window | null, path: string, note?: RecentNote): void {
    const others = readRecent(window).filter(([other]) => other !== path)
    try {
        window?.localStorage.setItem(
            RECENT_KEY,
            JSON.stringify(
                [...(note === undefined ? [] : [note]), ...others].slice(0, RECENT_NOTES)
            )
        )
    } catch {
        // A blocked storage: the palette has no recent notes.
    }
}

/** True when the site answers that a note is not there any more; false when nothing says so. */
async function isGone(path: string): Promise<boolean> {
    try {
        const answer = await fetch(path, { method: 'HEAD', signal: AbortSignal.timeout(2_000) })
        return answer.status === 404 || answer.status === 410
    } catch {
        // Offline or slow: the note opens as from any other link.
        return false
    }
}

/** What the events of the palette can say (AN-07): never the text of a query, a title or a path. */
type EventProps = Readonly<Record<string, string | number | boolean>>

/**
 * Sends an event through `window.plausible`, the queue of the shared script or
 * the script of the analytics; without analytics nothing leaves the page. The
 * address of the event is the home page, because the address of a note is its
 * path and the one of the search page holds the query. The event does not
 * count as an interaction, so the bounce rate stays comparable (business rule 9).
 * It never throws: the event never breaks the palette.
 */
function send(
    host: (Window & { plausible?: (event: string, options: object) => void }) | null,
    event: string,
    props: EventProps
): void {
    try {
        host?.plausible?.(event, { u: `${host.location.origin}/`, interactive: false, props })
    } catch {
        // No analytics: the palette works all the same.
    }
}

/** What opened the palette: a key, else the search form of the home page or the control of the header. */
function triggerOf(opener: HTMLElement | null, key: string | undefined): string {
    if (key !== undefined) return key === '/' ? 'slash' : 'shortcut'
    return opener?.closest(`[${PALETTE_FORM}]`) ? 'home' : 'header'
}

/** An id that no element of the page has. */
function freeId(document: Document, base: string): string {
    let id = base
    for (let number = 2; document.getElementById(id) !== null; number += 1) {
        id = `${base}-${String(number)}`
    }
    return id
}

function element<K extends keyof HTMLElementTagNameMap>(
    document: Document,
    tag: K,
    className: string,
    text?: string
): HTMLElementTagNameMap[K] {
    const made = document.createElement(tag)
    made.className = className
    if (text !== undefined) made.textContent = text
    return made
}

/** The magnifier of the field, as the one of the header. */
function magnifier(document: Document): SVGSVGElement {
    const svg = 'http://www.w3.org/2000/svg'
    const icon = document.createElementNS(svg, 'svg')
    for (const [name, value] of Object.entries({
        'class': 'palette-icon',
        'viewBox': '0 0 24 24',
        'fill': 'none',
        'stroke': 'currentColor',
        'stroke-width': '2',
        'aria-hidden': 'true'
    })) {
        icon.setAttribute(name, value)
    }
    const circle = document.createElementNS(svg, 'circle')
    circle.setAttribute('cx', '11')
    circle.setAttribute('cy', '11')
    circle.setAttribute('r', '7')
    const line = document.createElementNS(svg, 'path')
    line.setAttribute('d', 'm20 20-3.5-3.5')
    icon.append(circle, line)
    return icon
}

/** What the palette reads of the page at each opening. */
function factsOf(document: Document): PageFacts {
    const canonical =
        document.querySelector('link[rel="canonical"]')?.getAttribute('href') ?? undefined
    const notePath =
        canonical !== undefined && document.querySelector('[data-note-body]') !== null
            ? new URL(canonical).pathname
            : undefined
    const mode = document.querySelector('[data-mode-choice]')
        ? document.documentElement.dataset['theme'] === 'light'
            ? 'light'
            : 'dark'
        : undefined
    const design = document.querySelector('[data-design-choice]')
        ? designOf(null, document.documentElement.dataset['design'] ?? null)
        : undefined
    const view = document.defaultView
    const offer = view === null ? undefined : installOffer(view)
    return {
        ...(canonical === undefined ? {} : { canonical }),
        ...(notePath === undefined ? {} : { notePath }),
        ...(mode === undefined ? {} : { mode }),
        ...(design === undefined ? {} : { design }),
        properties: document.querySelector('details[data-properties]') !== null,
        // The reader mode hides the local graph (R109): no command for it then.
        localGraph:
            document.querySelector('details[data-local-graph]') !== null &&
            document.documentElement.dataset['reader'] !== 'on',
        graph: document.querySelector('[data-graph]') !== null,
        ...(document.querySelector('[data-reader-toggle="band"]') === null
            ? {}
            : { reader: document.documentElement.dataset['reader'] === 'on' }),
        ...(offer === undefined ? {} : { install: offer })
    }
}

/** The actions of the commands in the browser. */
function pageActions(document: Document, sources: Parameters<typeof randomNote>[0]): PageActions {
    return {
        go: (path, newTab) => {
            if (newTab) {
                document.defaultView?.open(path, '_blank', 'noopener')
            } else {
                document.location.assign(path)
            }
        },
        copy: async (text) => {
            const clipboard = document.defaultView?.navigator.clipboard
            if (clipboard === undefined) throw new Error('no clipboard')
            await clipboard.writeText(text)
        },
        // The choices of the closed Appearance panel of the header: their change runs
        // the one function of the mode (`modeSwitchScript`) and of the theme
        // (`designSwitchScript`).
        switchMode: () => {
            document.querySelector<HTMLElement>('[data-mode-choice]:not(:checked)')?.click()
        },
        chooseDesign: (design) => {
            document.querySelector<HTMLElement>(`[data-design-choice][value="${design}"]`)?.click()
        },
        toggleProperties: () => {
            // On a phone the panel is a sheet that its button opens (issue 141): it
            // opens after the palette closed, which gives the focus back to the page.
            const sheet = document.querySelector<HTMLElement>('[data-sheet-button="properties"]')
            // The More button shows on a phone only: it says that the sheets are on (`sheet-mode.ts`).
            if (sheet !== null && document.querySelector<HTMLElement>('[data-more]')?.offsetWidth) {
                setTimeout(() => {
                    sheet.click()
                })
                return
            }
            const panel = document.querySelector<HTMLDetailsElement>('details[data-properties]')
            if (panel === null) return
            panel.open = !panel.open
            if (panel.open) panel.scrollIntoView({ block: 'nearest' })
        },
        // After the palette closed, as the properties: the sheet of a phone takes the focus.
        // The loader comes with the script of the note page, so the first
        // opening of the palette does not load it (R57).
        toggleLocalGraph: () => {
            void import('../graph/local-loader.ts').then(({ toggleLocalGraph }) => {
                setTimeout(() => {
                    toggleLocalGraph(document)
                })
            })
        },
        graph: (action) => {
            setTimeout(() => {
                if (action === 'search') {
                    document.querySelector<HTMLElement>('[data-graph-search]')?.focus()
                } else if (action === 'filters') {
                    const filters =
                        document.querySelector<HTMLDetailsElement>('[data-graph-filters]')
                    if (filters === null) return
                    filters.open = true
                    filters.querySelector<HTMLElement>('input, select')?.focus()
                } else {
                    // The reset and the full screen are the buttons of the page.
                    document.querySelector<HTMLElement>(`[data-graph-${action}]`)?.click()
                }
            })
        },
        // The button of the header (hidden on a phone): its click opens the drawer. It opens
        // after the palette closed, which gives the focus back to the control that had it.
        openFolders: () => {
            setTimeout(() => {
                document.querySelector<HTMLElement>('[data-folders-link]')?.click()
            })
        },
        // The toggle of the title band: its click runs the one function of the reader mode.
        toggleReader: () => {
            document.querySelector<HTMLElement>('[data-reader-toggle="band"]')?.click()
        },
        randomNote: () => randomNote(sources),
        install: () => {
            const view = document.defaultView
            return view === null ? Promise.resolve(undefined) : install(view)
        }
    }
}

function counted(value: number, one: string, many: string): string {
    return `${value.toLocaleString('en')} ${value === 1 ? one : many}`
}

/** Makes the palette of a page. Nothing shows until the first opening. */
export function createPalette(document: Document, options: PaletteOptions = {}): Palette {
    const sources = siteSources(TITLES, FULL_TEXT)
    const search = options.search ?? createSearch(sources)
    const actions = options.actions ?? pageActions(document, sources)
    const timer = options.timer ?? clock
    const gone = options.gone ?? isGone

    const dialog = element(document, 'dialog', 'palette')
    dialog.setAttribute('aria-label', 'Search and commands')
    const panel = element(document, 'div', 'palette-panel')
    const bar = element(document, 'div', 'palette-bar')
    const input = element(document, 'input', 'palette-field')
    const listId = freeId(document, 'palette-results')
    Object.entries({
        'type': 'text',
        'role': 'combobox',
        'aria-label': FIELD_NAME,
        'aria-autocomplete': 'list',
        'aria-controls': listId,
        'aria-expanded': 'false',
        'placeholder': 'Search the notes, or type > for the commands',
        'enterkeyhint': 'go',
        'autocomplete': 'off',
        'autocapitalize': 'off',
        'spellcheck': 'false'
    }).forEach(([name, value]) => {
        input.setAttribute(name, value)
    })
    const close = element(document, 'button', 'button-quiet palette-close', 'Close')
    close.type = 'button'
    close.setAttribute('data-palette-close', '')
    bar.append(magnifier(document), input, close)
    const status = element(document, 'p', 'palette-status')
    status.setAttribute('aria-live', 'polite')
    const list = element(document, 'div', 'palette-list')
    list.id = listId
    list.setAttribute('role', 'listbox')
    list.setAttribute('aria-label', 'Results')
    const hints = element(document, 'p', 'palette-hints')
    for (const [keys, text] of [
        [['↑', '↓'], 'to move'],
        [['Enter'], 'to open'],
        [['Esc'], 'to close'],
        [[COMMANDS_PREFIX], 'for the commands alone']
    ] as const) {
        const hint = element(document, 'span', 'palette-hint')
        for (const key of keys) hint.append(element(document, 'kbd', 'key', key))
        hint.append(document.createTextNode(` ${text}`))
        hints.append(hint)
    }
    panel.append(bar, status, list, hints)
    dialog.append(panel)
    const idBase = freeId(document, 'palette-option')

    let opener: HTMLElement | null = null
    let commands: Command[] = []
    let recent: RecentNote[] = []
    let titles: readonly TitleMatch[] = []
    let hits: FullTextHit[] = []
    /** True while the row of the full text shows. */
    let offered = false
    let said = ''
    /** The message of a command, until the next key. */
    let notice = ''
    let rows: Row[] = []
    let activeKey: string | undefined
    /** True when the reader moved the selection: it stays on its row as the answers come. */
    let chosen = false
    /** The last busy state of the full text that the session gave: the list shows it when it draws. */
    let busy: boolean | undefined
    /** A press on a row that waits for its click: the answers wait too (issue 257). */
    const hold: {
        /** True from the press to its click, or to its end with no click. */
        pressed: boolean
        /** True when an answer came during the press: it is drawn at the end. */
        waiting: boolean
        /** The end of a press whose click did not come after its release. */
        clickWait: unknown
    } = { pressed: false, waiting: false, clickWait: undefined }

    /** The search of the field for the analytics: its query, what it found, and whether its event went. */
    const asked: { query: string; count: number | undefined; sent: boolean; wait: unknown } = {
        query: '',
        count: undefined,
        sent: false,
        wait: undefined
    }

    const query = (): string => input.value.trim()
    const commandsOnly = (): boolean => query().startsWith(COMMANDS_PREFIX)

    const goTo = (path: string): Row['run'] => {
        return (newTab) => {
            actions.go(path, newTab)
            return undefined
        }
    }

    /** Opens a note, which becomes the first of the recent notes. */
    const openNote = (path: string, title: string, type: string | undefined): Row['run'] => {
        return (newTab) => {
            keepRecent(
                document.defaultView,
                path,
                type === undefined ? [path, title] : [path, title, type]
            )
            actions.go(path, newTab)
            return undefined
        }
    }

    /** Opens a recent note, when the site still has it. */
    const openRecent = ([path, title, type]: RecentNote): Row['run'] => {
        return async (newTab) => {
            if (await gone(path)) {
                keepRecent(document.defaultView, path)
                recent = readRecent(document.defaultView)
                return 'This note is no longer on the site.'
            }
            // The reader closed the palette during the check.
            if (dialog.open) void openNote(path, title, type)(newTab)
            return undefined
        }
    }

    const rowsNow = (): Row[] => {
        const commandRows = (text: string): Row[] =>
            matchCommands(text, commands).map((command) => ({
                key: `command ${command.id}`,
                group: 'commands',
                title: command.title,
                ...(command.keys === undefined ? {} : { keys: command.keys }),
                run: (newTab) => command.run(actions, { newTab })
            }))
        if (commandsOnly()) return commandRows(query().slice(COMMANDS_PREFIX.length))
        const text = query()
        if (text === '') {
            return [
                ...recent.map((note): Row => ({
                    key: `note ${note[0]}`,
                    group: 'recent',
                    title: note[1],
                    ...(note[2] === undefined ? {} : { badge: note[2] }),
                    run: openRecent(note)
                })),
                ...commandRows('')
            ]
        }
        const found: Row[] = titles.map((match) => ({
            key: `note ${match.path}`,
            group: 'titles',
            title: match.text,
            ...(match.type === undefined ? {} : { badge: match.type }),
            under: match.aliasOf === undefined ? match.description : `Alias of ${match.aliasOf}`,
            run: openNote(match.path, match.aliasOf ?? match.text, match.type)
        }))
        if (offered) {
            found.push({
                key: TEXT_KEY,
                group: 'text',
                title: 'Search in the text of the notes',
                stays: true,
                run: () => {
                    session.searchText()
                    return undefined
                }
            })
        }
        for (const hit of hits) {
            found.push({
                key: `note ${hit.path}`,
                group: 'text',
                title: hit.title,
                ...(hit.type === undefined ? {} : { badge: hit.type }),
                excerpt: hit.excerpt,
                run: openNote(hit.path, hit.title, hit.type)
            })
        }
        if (Array.from(text).length >= 2) {
            found.push({
                key: ALL_KEY,
                group: 'text',
                title: `All results for “${text}”`,
                run: goTo(`${SEARCH_PAGE}?${new URLSearchParams({ q: text }).toString()}`)
            })
        }
        return [...found, ...commandRows(text)]
    }

    const optionOf = (row: Row, index: number): HTMLElement => {
        const option = element(document, 'div', 'palette-option')
        option.id = `${idBase}-${String(index)}`
        option.setAttribute('role', 'option')
        option.dataset['index'] = String(index)
        const head = element(document, 'span', 'palette-option-head')
        const title = element(document, 'span', 'palette-option-title', row.title)
        title.setAttribute('data-palette-title', '')
        head.append(title)
        if (row.badge !== undefined) {
            const badge = element(document, 'span', 'badge', row.badge)
            badge.dataset['typeFamily'] = typeFamilyOfLabel(row.badge)
            head.append(badge)
        }
        for (const key of row.keys ?? []) head.append(element(document, 'kbd', 'key', key))
        option.append(head)
        if (row.under !== undefined) {
            option.append(
                element(document, 'span', 'palette-option-under palette-option-line', row.under)
            )
        }
        if (row.excerpt !== undefined && row.excerpt.length > 0) {
            const line = element(document, 'span', 'palette-option-under')
            for (const piece of row.excerpt) {
                if (piece.marked) {
                    line.append(element(document, 'mark', '', piece.text))
                } else {
                    line.append(document.createTextNode(piece.text))
                }
            }
            option.append(line)
        }
        return option
    }

    const select = (index: number): void => {
        const options = list.querySelectorAll<HTMLElement>('[role="option"]')
        options.forEach((option, at) => {
            option.setAttribute('aria-selected', String(at === index))
        })
        const chosen = options[index]
        activeKey = rows[index]?.key
        if (chosen === undefined) {
            input.removeAttribute('aria-activedescendant')
            return
        }
        input.setAttribute('aria-activedescendant', chosen.id)
        chosen.scrollIntoView({ block: 'nearest' })
    }

    const showBusy = (): void => {
        if (busy !== undefined) list.setAttribute('aria-busy', String(busy))
    }

    const draw = (): void => {
        hold.waiting = false
        showBusy()
        const before = rows.findIndex((row) => row.key === activeKey)
        rows = rowsNow()
        const groups: HTMLElement[] = []
        let current: { name: Group; box: HTMLElement } | undefined
        rows.forEach((row, index) => {
            if (current?.name !== row.group) {
                const box = element(document, 'div', 'palette-group')
                box.setAttribute('role', 'group')
                const label = element(
                    document,
                    'div',
                    'palette-group-label',
                    GROUP_LABELS[row.group]
                )
                label.id = `${idBase}-${row.group}`
                label.setAttribute('role', 'presentation')
                box.setAttribute('aria-labelledby', label.id)
                box.append(label)
                groups.push(box)
                current = { name: row.group, box }
            }
            current.box.append(optionOf(row, index))
        })
        list.replaceChildren(...groups)
        input.setAttribute('aria-expanded', String(rows.length > 0))
        let kept = chosen ? rows.findIndex((row) => row.key === activeKey) : 0
        // The results of the full text take the place of its row: the selection stays there.
        if (kept === -1 && activeKey === TEXT_KEY) kept = Math.min(before, rows.length - 1)
        select(Math.max(kept, 0))
        const count = rows.length
        const line =
            notice !== ''
                ? notice
                : commandsOnly()
                  ? count === 0
                      ? 'No command matches.'
                      : counted(count, 'command', 'commands')
                  : said
        // The live region speaks at each write: only a new text is written.
        if (status.textContent !== line) status.textContent = line
    }

    /**
     * Draws the list, or waits while a press on a row is held: a row that the
     * list replaced between the press and the release would lose the click.
     */
    const render = (): void => {
        if (hold.pressed) {
            hold.waiting = true
            return
        }
        draw()
    }

    /** The end of a press: the answer that waited is drawn. */
    const release = (): void => {
        timer.clear(hold.clickWait)
        if (!hold.pressed) return
        hold.pressed = false
        if (hold.waiting) draw()
    }

    /** A press that a key of the field or the closing ends: the next drawing ends it. */
    const forget = (): void => {
        timer.clear(hold.clickWait)
        hold.pressed = false
    }

    /** Sends the search of the field, one time for a query, when it has an answer. */
    const sendSearch = (): void => {
        timer.clear(asked.wait)
        if (asked.sent || asked.count === undefined) return
        asked.sent = true
        // No note, but a command of that name: the reader looked for the command.
        if (asked.count === 0 && matchCommands(asked.query, commands).length > 0) return
        send(document.defaultView, 'palette_search', {
            query_length: Array.from(asked.query).length,
            result_count: asked.count,
            zero_results: asked.count === 0
        })
    }

    const view: SearchView = {
        showTitles(matches) {
            titles = matches
            // No title is no answer yet: the full text can still find the query.
            asked.count = matches.length || undefined
            render()
        },
        showText(found, { append }) {
            hits = append ? [...hits, ...found] : [...found]
            render()
        },
        clearText() {
            hits = []
            render()
        },
        offerText(offer) {
            offered = offer
            render()
        },
        // The busy state waits with the list: the live region speaks them together.
        textPending(pending) {
            busy = pending
            if (hold.pressed) hold.waiting = true
            else showBusy()
        },
        // The palette has no "More results": the session gives it no shorter announcement.
        say(message) {
            said = message
            render()
        },
        answered(count) {
            asked.count = count
            timer.clear(asked.wait)
            asked.wait = timer.set(sendSearch, SEARCH_WAIT)
        },
        setQuery() {
            // The palette leaves the address of the page as it is.
        }
    }
    const session = createSession(search, view, timer)

    const changed = (): void => {
        forget()
        notice = ''
        chosen = false
        const text = commandsOnly() ? '' : query()
        // The query as the session searches it: it gives no new answer to the same one.
        const searched = limited(text)
        if (searched !== asked.query) {
            // A reader who empties the field ends the search; one who types on changes it.
            if (searched === '') sendSearch()
            timer.clear(asked.wait)
            Object.assign(asked, { query: searched, count: undefined, sent: false })
        }
        session.type(text)
        render()
    }

    const run = async (row: Row, newTab: boolean): Promise<void> => {
        if (row.stays === true) {
            // The selection goes to the row, so the results take its place.
            chosen = true
            select(rows.indexOf(row))
        } else {
            sendSearch()
            const all = row.key === ALL_KEY
            send(document.defaultView, 'palette_selected', {
                group: all ? 'all' : row.group,
                position: all ? 1 : rows.filter(({ group }) => group === row.group).indexOf(row) + 1
            })
        }
        const message = await row.run(newTab)
        if (message !== undefined) {
            notice = message
            render()
            return
        }
        if (!newTab && row.stays !== true) palette.close()
    }

    input.addEventListener('input', changed)
    close.addEventListener('click', () => {
        palette.close()
    })
    list.addEventListener('pointermove', (event) => {
        const option = elementOf(event.target)?.closest('[role="option"]')
        const index = Number(option?.getAttribute('data-index') ?? -1)
        if (index >= 0 && rows[index]?.key !== activeKey) {
            chosen = true
            select(index)
        }
    })
    // A press on a row keeps the focus in the field.
    list.addEventListener('mousedown', (event) => {
        event.preventDefault()
    })
    // A press on a row holds the answers until its click, or until it ends with no click.
    list.addEventListener('pointerdown', (event) => {
        const option = elementOf(event.target)?.closest('[role="option"]')
        if (option === null || option === undefined || event.button !== 0 || !event.isPrimary) {
            return
        }
        timer.clear(hold.clickWait)
        hold.pressed = true
    })
    // The click of a tap comes after the release: the answers wait for it a little longer.
    list.addEventListener('pointerup', () => {
        if (!hold.pressed) return
        timer.clear(hold.clickWait)
        hold.clickWait = timer.set(release, CLICK_WAIT)
    })
    list.addEventListener('pointercancel', release)
    list.addEventListener('contextmenu', release)
    // A pointer that leaves the list with its button held ends the press. Not a
    // leave event: a finger that lifts leaves the list before its click, and a
    // phone has no hover listener (the mobile rules). A held finger stays on its row.
    // A mouse that moves with no button held lost its release (out of the window).
    dialog.addEventListener('pointermove', (event) => {
        if (!hold.pressed) return
        const left = event.buttons !== 0 && !list.contains(elementOf(event.target))
        if (left || (event.pointerType === 'mouse' && event.buttons === 0)) release()
    })
    // A release that the page never gets: the window loses the focus, or the page is hidden.
    // These listeners live while the palette is open.
    let listening = false
    const hidden = (): void => {
        if (document.visibilityState === 'hidden') release()
    }
    const listen = (on: boolean): void => {
        if (listening === on) return
        listening = on
        const page = document.defaultView
        if (on) {
            page?.addEventListener('blur', release)
            document.addEventListener('visibilitychange', hidden)
        } else {
            page?.removeEventListener('blur', release)
            document.removeEventListener('visibilitychange', hidden)
        }
    }
    list.addEventListener('click', (event) => {
        const option = elementOf(event.target)?.closest('[role="option"]')
        const row = rows[Number(option?.getAttribute('data-index') ?? -1)]
        if (row !== undefined) void run(row, event.ctrlKey || event.metaKey)
        release()
    })
    // A click on the backdrop closes the palette: the panel fills the dialog. A
    // press that starts in the panel (a selection of the field) and ends on the
    // backdrop closes nothing.
    let pressedBackdrop = false
    dialog.addEventListener('pointerdown', (event) => {
        pressedBackdrop = event.target === dialog
    })
    dialog.addEventListener('click', (event) => {
        if (event.target === dialog && pressedBackdrop) palette.close()
        pressedBackdrop = false
    })
    dialog.addEventListener('keydown', (event) => {
        // A key of a composition (an input method) belongs to the field.
        if (event.isComposing) return
        const index = rows.findIndex((row) => row.key === activeKey)
        switch (event.key) {
            case 'ArrowDown':
            case 'ArrowUp': {
                event.preventDefault()
                if (rows.length === 0) return
                const step = event.key === 'ArrowDown' ? 1 : -1
                chosen = true
                select((index + step + rows.length) % rows.length)
                return
            }
            case 'Enter': {
                if (event.target !== input) return
                event.preventDefault()
                const row = rows[index]
                if (row !== undefined) void run(row, event.ctrlKey || event.metaKey)
                return
            }
            case 'Escape': {
                event.preventDefault()
                if (input.value !== '') {
                    input.value = ''
                    changed()
                } else {
                    palette.close()
                }
                return
            }
            case 'Tab': {
                // The focus stays in the dialog: the field and the close button.
                event.preventDefault()
                ;(document.activeElement === input ? close : input).focus()
                return
            }
        }
    })
    // The end of an opening: the class goes and the focus goes back to the
    // opener, or out of the hidden field when there is none. The browser fires
    // the close event as a later task and leaves the focus in the field until
    // then: a `/` typed in that time was text of a field for the loader, and
    // opened nothing. So `close()` ends the opening at once, and the event
    // ends a closing of the browser (the back gesture of a phone). When the
    // palette is open again by the time of the event, the focus and the class
    // stay with it.
    const ended = (): void => {
        if (dialog.open) return
        forget()
        sendSearch()
        listen(false)
        document.documentElement.classList.remove('palette-open')
        if (opener?.isConnected === true) {
            opener.focus()
        } else if (dialog.contains(document.activeElement)) {
            input.blur()
            close.blur()
        }
        opener = null
    }
    dialog.addEventListener('close', ended)

    const palette: Palette = {
        open(from, typed, key) {
            if (!dialog.open) {
                send(document.defaultView, 'palette_opened', { trigger: triggerOf(from, key) })
                opener = from
                commands = commandsOf(factsOf(document))
                recent = readRecent(document.defaultView)
                if (!dialog.isConnected) document.body.append(dialog)
                input.value = typed
                document.documentElement.classList.add('palette-open')
                dialog.showModal()
                listen(true)
                changed()
            }
            input.focus()
            if (typed === '') {
                input.select()
            } else {
                // The text typed while the palette loaded: the next letter adds to it.
                input.setSelectionRange(input.value.length, input.value.length)
            }
        },
        close() {
            if (!dialog.open) return
            dialog.close()
            ended()
        }
    }
    return palette
}
