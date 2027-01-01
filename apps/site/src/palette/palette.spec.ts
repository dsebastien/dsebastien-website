import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import type { FullTextHit, Search } from '../search/engine.ts'
import type { Timer } from '../search/session.ts'
import type { TitleMatch } from '../search/titles.ts'
import type { PageActions } from './commands.ts'
import { createPalette, type Palette } from './palette.ts'

// The command palette (SRCH-05 to SRCH-09, issue 122): one dialog with the
// search first (the titles, then the full text) and the commands. A DOM test
// (issue 100, point 10): the opening, the focus, the keys, the mouse, the
// closing, and the roles of a combobox and a listbox. The search is a fake
// and the clock of the full text is driven by the test.

let window: Window
let document: Document

const PAGE = `
    <header><a href="/-/search" data-palette>Search</a><div hidden><input type="radio" name="mode" value="dark" data-mode-choice checked><input type="radio" name="mode" value="light" data-mode-choice></div></header>
    <main><p id="text" tabindex="-1">Text</p></main>`

const TITLES: Record<string, TitleMatch[]> = {
    co: [
        {
            text: 'Compost basics',
            path: '/10+Garden/Compost+basics',
            type: 'Permanent note',
            description: 'What rots, and why.'
        },
        {
            text: 'Compost tea',
            path: '/10+Garden/Compost+tea',
            aliasOf: 'Liquid fertiliser',
            description: 'Water for hungry plants.'
        }
    ]
}
const HITS: FullTextHit[] = [
    {
        path: '/10+Garden/Rain+barrel',
        title: 'Rain barrel',
        excerpt: [
            { text: 'Water for the ', marked: false },
            { text: 'compost', marked: true }
        ]
    },
    // A note that the titles show already: the full text leaves it out.
    { path: '/10+Garden/Compost+basics', title: 'Compost basics', excerpt: [] }
]

/** The queries that the full text got. */
let asked: string[]
/** The full text answers when this settles. */
let gate: Promise<void>

/** A search that answers at once: titles for queries that start with "co", the full text for "com". */
const search: Search = {
    titles: (query) => Promise.resolve(TITLES[query.slice(0, 2)] ?? []),
    fullText: async (query) => {
        asked.push(query)
        await gate
        return query.startsWith('com')
            ? {
                  total: HITS.length,
                  hits: (from, count) => Promise.resolve(HITS.slice(from, from + count))
              }
            : { total: 0, hits: () => Promise.resolve([]) }
    }
}

/** A clock that runs its callbacks when the test says; a cleared callback never runs. */
function manualTimer(): Timer & { run(): void } {
    let waiting = new Map<number, () => void>()
    let last = 0
    return {
        set: (callback) => {
            last += 1
            waiting.set(last, callback)
            return last
        },
        clear: (handle) => {
            if (typeof handle === 'number') waiting.delete(handle)
        },
        run: () => {
            const now = waiting
            waiting = new Map()
            for (const callback of now.values()) callback()
        }
    }
}

let done: string[]
let timer: ReturnType<typeof manualTimer>
let palette: Palette

const actions: PageActions = {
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

beforeEach(() => {
    window = new Window({ url: 'https://notes.dsebastien.net/' })
    document = window.document as unknown as Document
    document.body.innerHTML = PAGE
    done = []
    asked = []
    gate = Promise.resolve()
    timer = manualTimer()
    palette = createPalette(document, { search, actions, timer })
})

afterEach(async () => {
    await window.happyDOM.close()
})

/** Lets the promises of the fake search settle. */
async function settle(): Promise<void> {
    for (let turn = 0; turn < 5; turn += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0))
    }
}

function dialog(): HTMLDialogElement {
    const element = document.querySelector('dialog')
    if (element === null) throw new Error('no dialog')
    return element
}

function field(): HTMLInputElement {
    const element = dialog().querySelector<HTMLInputElement>('input')
    if (element === null) throw new Error('no field')
    return element
}

function key(init: {
    key: string
    ctrlKey?: boolean
    metaKey?: boolean
    shiftKey?: boolean
}): boolean {
    const target = document.activeElement ?? document.body
    const event = new window.KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true })
    target.dispatchEvent(event as unknown as Event)
    return event.defaultPrevented
}

async function type(text: string): Promise<void> {
    field().value = text
    field().dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event)
    await settle()
}

const TEXT_ROW = 'Search in the text of the notes'

/** The row of this title. */
function option(title: string): HTMLElement | undefined {
    return [...dialog().querySelectorAll<HTMLElement>('[role="option"]')].find(
        (row) => row.querySelector('[data-palette-title]')?.textContent === title
    )
}

/** The reader activates the row of the full text. */
async function ask(): Promise<void> {
    const row = option(TEXT_ROW)
    if (row === undefined) throw new Error('no row of the full text')
    row.click()
    await settle()
}

/** The groups and the options of the list, as the reader sees them. */
function shown(): string[] {
    const lines: string[] = []
    for (const group of dialog().querySelectorAll('[role="group"]')) {
        const label = document.getElementById(group.getAttribute('aria-labelledby') ?? '')
        lines.push(`# ${label?.textContent ?? ''}`)
        for (const option of group.querySelectorAll('[role="option"]')) {
            lines.push(option.querySelector('[data-palette-title]')?.textContent ?? '')
        }
    }
    return lines
}

function active(): string {
    const id = field().getAttribute('aria-activedescendant') ?? ''
    const option = id === '' ? null : document.getElementById(id)
    return option?.querySelector('[data-palette-title]')?.textContent ?? ''
}

function status(): string {
    return dialog().querySelector('[aria-live="polite"]')?.textContent ?? ''
}

describe('the opening (SRCH-08)', () => {
    test('opens a modal dialog with the focus in the field, and the commands of the page', () => {
        document.getElementById('text')?.focus()
        palette.open(document.getElementById('text'), '')

        expect(dialog().open).toBe(true)
        expect(dialog().getAttribute('aria-label')).toBe('Search and commands')
        expect(document.activeElement).toBe(field())
        expect(shown()).toEqual([
            '# Commands',
            'Go to the home page',
            'Go to the search page',
            'Go to the notes added recently',
            'Go to the notes updated recently',
            'Go to the library',
            'Open the folders',
            'Open the graph',
            'Open a random note',
            'Switch to the light mode'
        ])
        expect(active()).toBe('Go to the home page')
    })

    test('the field is a combobox that controls a listbox of options', () => {
        palette.open(null, '')
        const input = field()
        const list = document.getElementById(input.getAttribute('aria-controls') ?? '')

        expect(input.getAttribute('role')).toBe('combobox')
        expect(input.getAttribute('aria-autocomplete')).toBe('list')
        expect(input.getAttribute('aria-expanded')).toBe('true')
        expect(input.getAttribute('aria-label')).toBe('Search the notes or run a command')
        expect(input.getAttribute('enterkeyhint')).toBe('go')
        expect(list?.getAttribute('role')).toBe('listbox')
        const options = [...(list?.querySelectorAll('[role="option"]') ?? [])]
        expect(options.length).toBeGreaterThan(0)
        expect(options.map((option) => option.getAttribute('aria-selected'))).toEqual([
            'true',
            ...options.slice(1).map(() => 'false')
        ])
    })

    test('the text typed while the palette loaded is in the field and searched', async () => {
        palette.open(null, 'co')
        await settle()
        expect(field().value).toBe('co')
        // The caret goes after the text, so the next letter adds to it.
        expect(field().selectionStart).toBe(2)
        expect(field().selectionEnd).toBe(2)
        expect(shown().slice(0, 3)).toEqual(['# Titles', 'Compost basics', 'Compost tea'])
    })

    test('a second opening keeps one dialog and selects the text of the field', async () => {
        palette.open(null, '')
        await type('compost')
        palette.open(null, '')
        expect(document.querySelectorAll('dialog')).toHaveLength(1)
        expect(field().selectionStart).toBe(0)
        expect(field().selectionEnd).toBe('compost'.length)
    })
})

describe('the results as the reader types (SRCH-01)', () => {
    test('the titles answer at each key; the pause loads no full text (issue 275)', async () => {
        palette.open(null, '')
        await type('com')
        const before = [
            '# Titles',
            'Compost basics',
            'Compost tea',
            '# In the text',
            TEXT_ROW,
            'All results for “com”'
        ]
        expect(shown()).toEqual(before)
        expect(active()).toBe('Compost basics')

        timer.run()
        await settle()
        expect(asked).toEqual([])
        expect(shown()).toEqual(before)
        expect(status()).toBe('2 titles')
    })

    test('the row of the text runs the full text, without the notes of the titles, and keeps the palette open', async () => {
        palette.open(null, '')
        await type('com')
        await ask()
        expect(asked).toEqual(['com'])
        expect(dialog().open).toBe(true)
        expect(shown()).toEqual([
            '# Titles',
            'Compost basics',
            'Compost tea',
            '# In the text',
            'Rain barrel',
            'All results for “com”'
        ])
        // The selection goes to the first result of the text, in the place of the row.
        expect(active()).toBe('Rain barrel')
        expect(status()).toBe('2 titles, 1 note with these words in the text')
    })

    test('Enter on the row of the text searches, and says that it does while it loads', async () => {
        let open = (): void => undefined
        gate = new Promise((resolve) => {
            open = resolve
        })
        palette.open(null, '')
        await type('com')
        key({ key: 'ArrowDown' })
        key({ key: 'ArrowDown' })
        expect(active()).toBe(TEXT_ROW)
        expect(key({ key: 'Enter', ctrlKey: true })).toBe(true)
        await settle()
        expect(status()).toBe('Searching the text of the notes…')
        expect(active()).toBe(TEXT_ROW)
        open()
        await settle()
        expect(active()).toBe('Rain barrel')
        expect(done).toEqual([])
    })

    test('with no title, Enter before the pause searches the text, and the pause does it by itself', async () => {
        palette.open(null, '')
        await type('rain')
        expect(active()).toBe(TEXT_ROW)
        key({ key: 'Enter' })
        await settle()
        expect(asked).toEqual(['rain'])
        expect(done).toEqual([])
        await type('water')
        timer.run()
        await settle()
        expect(asked).toEqual(['rain', 'water'])
        expect(option(TEXT_ROW)).toBeUndefined()
    })

    test('a fast Enter, before the titles answer, does not ask for the text', async () => {
        for (const fails of [false, true]) {
            let answer = (): void => undefined
            const titles = new Promise<TitleMatch[]>((resolve, reject) => {
                answer = () => {
                    if (fails) reject(new Error('offline'))
                    else resolve(TITLES['co'] ?? [])
                }
            })
            document.querySelector('dialog')?.remove()
            palette = createPalette(document, {
                search: { ...search, titles: () => titles },
                actions,
                timer
            })
            palette.open(null, '')
            await type('com')
            expect(shown()).not.toContain(TEXT_ROW)
            key({ key: 'Enter' })
            await settle()
            expect(asked).toEqual([])
            answer()
            await settle()
            expect(shown()).toContain(TEXT_ROW)
        }
    })

    test('the row of the text stays selected when the text fails, so Enter tries again', async () => {
        gate = Promise.reject(new Error('offline'))
        gate.catch(() => undefined)
        palette.open(null, '')
        await type('com')
        await ask()
        expect(status()).toStartWith('The search could not load.')
        expect(active()).toBe(TEXT_ROW)
        gate = Promise.resolve()
        key({ key: 'Enter' })
        await settle()
        expect(active()).toBe('Rain barrel')
    })

    test('a new query goes back to the titles only', async () => {
        palette.open(null, '')
        await type('com')
        await ask()
        await type('comp')
        expect(option('Rain barrel')).toBeUndefined()
        expect(option(TEXT_ROW)).toBeDefined()
    })

    test('a row shows the type, the alias and the excerpt, with the words of the query marked', async () => {
        palette.open(null, '')
        await type('com')
        await ask()
        const rows = [...dialog().querySelectorAll('[role="option"]')]
        expect(rows[0]?.querySelector('.badge')?.textContent).toBe('Permanent note')
        expect(rows[0]?.querySelector<HTMLElement>('.badge')?.dataset['typeFamily']).toBe(
            'knowledge'
        )
        // One line under a title: the description, or the alias before it (issue 300).
        const under = (index: number): string[] =>
            [...(rows[index]?.querySelectorAll('.palette-option-line') ?? [])].map(
                (line) => line.textContent
            )
        expect(under(0)).toEqual(['What rots, and why.'])
        expect(under(1)).toEqual(['Alias of Liquid fertiliser'])
        expect(rows[2]?.querySelector('mark')?.textContent).toBe('compost')
    })

    test('a query of one letter asks for one more, and still finds the commands', async () => {
        palette.open(null, '')
        await type('h')
        expect(status()).toBe('Type two letters or more.')
        expect(shown()).toEqual(['# Commands', 'Go to the home page'])
    })

    test('the commands that the query names come after the notes', async () => {
        palette.open(null, '')
        await type('home')
        timer.run()
        await settle()
        expect(shown()).toEqual([
            '# In the text',
            'All results for “home”',
            '# Commands',
            'Go to the home page'
        ])
    })

    test('`>` in front shows the commands alone', async () => {
        palette.open(null, '')
        await type('>mode')
        timer.run()
        await settle()
        expect(shown()).toEqual(['# Commands', 'Switch to the light mode'])
        expect(status()).toBe('1 command')
    })

    test('nothing that matches says so', async () => {
        palette.open(null, '')
        await type('zz')
        timer.run()
        await settle()
        expect(status()).toBe('No note matches.')
        expect(shown()).toEqual(['# In the text', 'All results for “zz”'])
    })
})

describe('the keys and the mouse in the palette (SRCH-06)', () => {
    test('the arrows move the selection and wrap; the field keeps the focus', async () => {
        palette.open(null, '')
        await type('com')
        await ask()
        // The activation selected a row: the arrows go on from it.
        await type('compost')
        await type('com')
        expect(active()).toBe('Compost basics')
        expect(key({ key: 'ArrowDown' })).toBe(true)
        expect(active()).toBe('Compost tea')
        key({ key: 'ArrowDown' })
        key({ key: 'ArrowDown' })
        expect(active()).toBe('All results for “com”')
        key({ key: 'ArrowDown' })
        expect(active()).toBe('Compost basics')
        key({ key: 'ArrowUp' })
        expect(active()).toBe('All results for “com”')
        expect(document.activeElement).toBe(field())
        const selected = dialog().querySelectorAll('[aria-selected="true"]')
        expect(selected).toHaveLength(1)
    })

    test('the selection stays on its row when the full text arrives', async () => {
        let open = (): void => undefined
        gate = new Promise((resolve) => {
            open = resolve
        })
        palette.open(null, '')
        await type('com')
        await ask()
        key({ key: 'ArrowUp' })
        expect(active()).toBe('Compost tea')
        open()
        await settle()
        expect(active()).toBe('Compost tea')
    })

    test('Enter opens the selected note; Ctrl+Enter opens it in a new tab', async () => {
        palette.open(null, '')
        await type('com')
        key({ key: 'ArrowDown' })
        expect(key({ key: 'Enter', ctrlKey: true })).toBe(true)
        expect(done).toEqual(['go /10+Garden/Compost+tea (new tab)'])
        key({ key: 'Enter' })
        await settle()
        expect(done).toEqual(['go /10+Garden/Compost+tea (new tab)', 'go /10+Garden/Compost+tea'])
        expect(dialog().open).toBe(false)
    })

    test('Enter on "All results" opens the search page with the query', async () => {
        palette.open(null, '')
        await type('rain water')
        timer.run()
        await settle()
        key({ key: 'Enter' })
        await settle()
        expect(done).toEqual(['go /-/search?q=rain+water'])
    })

    test('Enter runs a command; a command with a message keeps the palette open and says it', async () => {
        document.head.innerHTML =
            '<link rel="canonical" href="https://notes.dsebastien.net/10+Garden/Rain+barrel">'
        palette.open(null, '')
        await type('>copy')
        key({ key: 'Enter' })
        await settle()
        expect(done).toEqual(['copy https://notes.dsebastien.net/10+Garden/Rain+barrel'])
        expect(dialog().open).toBe(true)
        expect(status()).toBe('The link of the page is copied.')

        await type('>light')
        key({ key: 'Enter' })
        await settle()
        expect(done.at(-1)).toBe('mode')
        expect(dialog().open).toBe(false)
    })

    test('the pointer selects a row and a click opens it, and the field keeps the focus', async () => {
        palette.open(null, '')
        await type('com')
        const rows = [...dialog().querySelectorAll('[role="option"]')]
        rows[1]?.dispatchEvent(
            new window.MouseEvent('pointermove', { bubbles: true }) as unknown as Event
        )
        expect(active()).toBe('Compost tea')
        const press = new window.MouseEvent('mousedown', { bubbles: true, cancelable: true })
        rows[0]?.dispatchEvent(press as unknown as Event)
        expect(press.defaultPrevented).toBe(true)
        ;(rows[0] as HTMLElement | undefined)?.click()
        await settle()
        expect(done).toEqual(['go /10+Garden/Compost+basics'])
    })
})

// Issue 257: a click is a press and a release on the same element. While a
// press on a row is held, the answers of the search wait, so the row stays
// under the pointer and the click opens it; they come after the click, or
// after a press that ends with no click.
describe('a press on a row while the full text arrives (issue 257)', () => {
    type Pointer = 'mouse' | 'touch'

    function options(): HTMLElement[] {
        return [...dialog().querySelectorAll<HTMLElement>('[role="option"]')]
    }

    function list(): HTMLElement {
        const element = dialog().querySelector<HTMLElement>('[role="listbox"]')
        if (element === null) throw new Error('no list')
        return element
    }

    function pointer(target: Element, type: string, kind: Pointer, buttons: number): void {
        target.dispatchEvent(
            new window.PointerEvent(type, {
                bubbles: type !== 'pointerleave',
                cancelable: true,
                button: 0,
                buttons,
                isPrimary: true,
                pointerType: kind
            }) as unknown as Event
        )
    }

    /** A press on the row at this place of the list. */
    function press(index: number, kind: Pointer = 'mouse'): HTMLElement {
        const row = options()[index]
        if (row === undefined) throw new Error(`no row ${String(index)}`)
        pointer(row, 'pointerdown', kind, 1)
        return row
    }

    /**
     * The release over the row that is now at the place of the press, then the
     * click of the browser: on the pressed row when the release is on it, else
     * on the list, the element that holds both.
     */
    function release(pressed: HTMLElement, index: number, kind: Pointer = 'mouse'): void {
        const under = options()[index] ?? list()
        pointer(under, 'pointerup', kind, 0)
        // A finger that lifts leaves the list too, before the click of its tap.
        if (kind === 'touch') pointer(list(), 'pointerleave', kind, 0)
        ;(under === pressed ? pressed : list()).click()
    }

    let open: () => void

    /** A query whose full text the reader asked for, and that did not answer yet. */
    async function asking(): Promise<void> {
        gate = new Promise((resolve) => {
            open = resolve
        })
        await type('com')
        await ask()
    }

    /** The full text answers. */
    async function fullText(): Promise<void> {
        open()
        await settle()
    }

    const BEFORE = [
        '# Titles',
        'Compost basics',
        'Compost tea',
        '# In the text',
        TEXT_ROW,
        'All results for “com”'
    ]
    const AFTER = [
        '# Titles',
        'Compost basics',
        'Compost tea',
        '# In the text',
        'Rain barrel',
        'All results for “com”'
    ]

    test('a click whose press came before the full text opens the row, which stays still', async () => {
        palette.open(null, '')
        await asking()
        const row = press(1)
        await fullText()
        expect(row.isConnected).toBe(true)
        expect(shown()).toEqual(BEFORE)
        // A move over the rows with the button held keeps the hold.
        pointer(options()[0] ?? list(), 'pointermove', 'mouse', 1)
        pointer(row, 'pointermove', 'mouse', 1)
        expect(shown()).toEqual(BEFORE)
        release(row, 1)
        await settle()
        expect(done).toEqual(['go /10+Garden/Compost+tea'])
        // The waiting answer comes after the click.
        expect(shown()).toEqual(AFTER)
        expect(status()).toBe('2 titles, 1 note with these words in the text')
    })

    test('a tap: the release of the finger draws nothing before the click, which opens the row', async () => {
        palette.open(null, '')
        await asking()
        const row = press(0, 'touch')
        await fullText()
        release(row, 0, 'touch')
        await settle()
        expect(done).toEqual(['go /10+Garden/Compost+basics'])
        expect(shown()).toEqual(AFTER)
    })

    test('a press that ends with no click shows the waiting answer', async () => {
        palette.open(null, '')
        const ends: Record<string, () => void> = {
            'the pointer leaves the list': () => {
                pointer(field(), 'pointermove', 'mouse', 1)
            },
            'the browser cancels the press': () => {
                pointer(list(), 'pointercancel', 'touch', 0)
            },
            'a long press shows the menu': () => {
                list().dispatchEvent(
                    new window.MouseEvent('contextmenu', { bubbles: true }) as unknown as Event
                )
            },
            'no click comes after the release': () => {
                pointer(list(), 'pointerup', 'touch', 0)
                expect(shown()).toEqual(BEFORE)
                timer.run()
            },
            // A release that the page never got (out of the window, a dialog of the system).
            'the mouse moves with no button held': () => {
                pointer(field(), 'pointermove', 'mouse', 0)
            },
            'the window loses the focus': () => {
                window.dispatchEvent(new window.Event('blur'))
            },
            'the page is hidden': () => {
                Object.defineProperty(document, 'visibilityState', {
                    value: 'hidden',
                    configurable: true
                })
                document.dispatchEvent(new window.Event('visibilitychange') as unknown as Event)
                Reflect.deleteProperty(document, 'visibilityState')
            }
        }
        for (const [name, end] of Object.entries(ends)) {
            await type('')
            await asking()
            press(1)
            await fullText()
            expect(shown(), name).toEqual(BEFORE)
            end()
            expect(shown(), name).toEqual(AFTER)
            expect(done, name).toEqual([])
        }
    })

    test('a second press soon after a tap with no click holds again: the wait of the first one ends nothing', async () => {
        palette.open(null, '')
        await asking()
        press(1, 'touch')
        pointer(list(), 'pointerup', 'touch', 0)
        const row = press(1, 'touch')
        await fullText()
        expect(row.isConnected).toBe(true)
        expect(shown()).toEqual(BEFORE)
        release(row, 1, 'touch')
        await settle()
        expect(done).toEqual(['go /10+Garden/Compost+tea'])
    })

    test('a moving finger and a move of the mouse with its button held keep the hold', async () => {
        palette.open(null, '')
        await asking()
        press(1, 'touch')
        await fullText()
        pointer(options()[0] ?? list(), 'pointermove', 'touch', 1)
        pointer(field(), 'pointermove', 'touch', 0)
        expect(shown()).toEqual(BEFORE)
    })

    test('the busy state and the count wait with the list, as the live region speaks them', async () => {
        palette.open(null, '')
        await asking()
        const busy = (): string | null => list().getAttribute('aria-busy')
        const before = status()
        expect(busy()).toBe('true')
        const row = press(1)
        await fullText()
        expect(busy()).toBe('true')
        expect(status()).toBe(before)
        release(row, 1)
        expect(busy()).toBe('false')
        expect(status()).toBe('2 titles, 1 note with these words in the text')
    })

    test('the listeners of the window and the page go with the closing', () => {
        const added: string[] = []
        const removed: string[] = []
        for (const target of [window, document] as unknown as EventTarget[]) {
            const add = target.addEventListener.bind(target)
            const remove = target.removeEventListener.bind(target)
            target.addEventListener = (type, ...rest) => {
                added.push(type)
                add(type, ...rest)
            }
            target.removeEventListener = (type, ...rest) => {
                removed.push(type)
                remove(type, ...rest)
            }
        }
        palette.open(null, '')
        expect(added).toContain('blur')
        expect(added).toContain('visibilitychange')
        palette.close()
        dialog().dispatchEvent(new window.Event('close') as unknown as Event)
        expect(removed.toSorted()).toEqual(added.toSorted())
    })

    test('the keys work during a press: the arrows move on the shown rows, and a key of the field draws at once', async () => {
        palette.open(null, '')
        await asking()
        press(1)
        await fullText()
        // The reader activated the row of the text: the selection is on it.
        key({ key: 'ArrowUp' })
        expect(active()).toBe('Compost tea')
        // The next row of the rows that the reader sees, not of the waiting answer.
        key({ key: 'ArrowDown' })
        expect(active()).toBe(TEXT_ROW)
        await type('h')
        expect(shown()).toEqual(['# Commands', 'Go to the home page'])
        await asking()
        await fullText()
        expect(shown()).toEqual(AFTER)
    })

    test('a press that the closing ends holds nothing at the next opening', async () => {
        palette.open(null, '')
        await asking()
        press(1)
        palette.close()
        palette.open(null, 'com')
        await settle()
        await fullText()
        expect(shown()).toEqual(AFTER)
    })

    test('a press of another button or off the rows holds nothing', async () => {
        palette.open(null, '')
        await asking()
        options()[1]?.dispatchEvent(
            new window.PointerEvent('pointerdown', {
                bubbles: true,
                button: 2,
                buttons: 2,
                isPrimary: true,
                pointerType: 'mouse'
            }) as unknown as Event
        )
        await fullText()
        expect(shown()).toEqual(AFTER)
        await type('')
        await asking()
        pointer(list(), 'pointerdown', 'mouse', 1)
        await fullText()
        expect(shown()).toEqual(AFTER)
    })
})

describe('the closing and the focus', () => {
    test('Escape clears the query first, then closes and gives the focus back', async () => {
        const text = document.getElementById('text')
        text?.focus()
        palette.open(text, '')
        await type('com')

        expect(key({ key: 'Escape' })).toBe(true)
        expect(field().value).toBe('')
        expect(dialog().open).toBe(true)
        expect(shown()[0]).toBe('# Commands')

        key({ key: 'Escape' })
        await settle()
        expect(dialog().open).toBe(false)
        expect(document.activeElement).toBe(text)
    })

    test('the close button closes it, for a phone with no Escape key', async () => {
        const opener = document.querySelector<HTMLElement>('[data-palette]')
        palette.open(opener, '')
        const close = dialog().querySelector<HTMLButtonElement>('[data-palette-close]')
        expect(close?.textContent).toBe('Close')
        close?.click()
        await settle()
        expect(dialog().open).toBe(false)
        expect(document.activeElement).toBe(opener)
    })

    test('a palette opened again before the close event ends keeps the focus in its field', async () => {
        const opener = document.querySelector<HTMLElement>('[data-palette]')
        palette.open(opener, '')
        palette.close()
        palette.open(opener, '')
        // A browser fires the close event as a later task: it can arrive
        // after the next opening.
        dialog().dispatchEvent(new window.Event('close') as unknown as Event)
        await settle()
        expect(dialog().open).toBe(true)
        expect(document.activeElement).toBe(field())
        expect(document.documentElement.classList.contains('palette-open')).toBe(true)
    })

    test('the focus leaves the field at the closing, before the close event', () => {
        // A browser fires the close event as a later task, and leaves the focus
        // in the hidden field until then: a `/` typed in that time was text of
        // a field for the loader, and opened nothing. The fake holds the event back.
        const opener = document.querySelector<HTMLElement>('[data-palette]')
        palette.open(null, '')
        const later: Event[] = []
        const shown = dialog()
        const dispatch = shown.dispatchEvent.bind(shown)
        shown.dispatchEvent = (event) => {
            if (event.type !== 'close') return dispatch(event)
            later.push(event)
            return true
        }
        palette.close()
        expect(later).toHaveLength(1)
        expect(document.activeElement).not.toBe(field())
        expect(document.documentElement.classList.contains('palette-open')).toBe(false)

        opener?.focus()
        palette.open(opener, '')
        palette.close()
        expect(document.activeElement).toBe(opener)
    })

    test('a click on the backdrop closes it; a click in the panel or a drag out of it does not', async () => {
        const press = (target: Element): void => {
            target.dispatchEvent(
                new window.MouseEvent('pointerdown', { bubbles: true }) as unknown as Event
            )
        }
        palette.open(null, '')
        const status = dialog().querySelector<HTMLElement>('[aria-live]')
        if (status !== null) press(status)
        status?.click()
        expect(dialog().open).toBe(true)
        // A selection in the field that ends on the backdrop.
        press(field())
        dialog().click()
        expect(dialog().open).toBe(true)
        press(dialog())
        dialog().click()
        await settle()
        expect(dialog().open).toBe(false)
    })

    test('the status line is written only when its text changes', async () => {
        palette.open(null, '')
        await type('h')
        const status = dialog().querySelector('[aria-live]')
        const changes: unknown[] = []
        const observer = new window.MutationObserver((records) => changes.push(...records))
        observer.observe(status as unknown as Parameters<typeof observer.observe>[0], {
            childList: true,
            characterData: true,
            subtree: true
        })
        await type('h')
        await settle()
        observer.disconnect()
        expect(status?.textContent).toBe('Type two letters or more.')
        expect(changes).toEqual([])
    })

    test('Enter in a composition of an input method stays in the field', async () => {
        palette.open(null, '')
        await type('com')
        const event = new window.KeyboardEvent('keydown', {
            key: 'Enter',
            isComposing: true,
            bubbles: true,
            cancelable: true
        })
        field().dispatchEvent(event as unknown as Event)
        await settle()
        expect(event.defaultPrevented).toBe(false)
        expect(done).toEqual([])
    })

    test('a back gesture of a phone (the cancel of the dialog) closes it too', async () => {
        const opener = document.querySelector<HTMLElement>('[data-palette]')
        palette.open(opener, '')
        dialog().dispatchEvent(new window.Event('cancel', { cancelable: true }) as unknown as Event)
        dialog().close()
        await settle()
        expect(document.activeElement).toBe(opener)
    })

    test('Tab keeps the focus in the dialog, between the field and the close button', () => {
        palette.open(null, '')
        const close = dialog().querySelector('[data-palette-close]')
        expect(key({ key: 'Tab' })).toBe(true)
        expect(document.activeElement).toBe(close)
        key({ key: 'Tab' })
        expect(document.activeElement).toBe(field())
        key({ key: 'Tab', shiftKey: true })
        expect(document.activeElement).toBe(close)
    })

    test('a late answer of the search after the closing changes nothing', async () => {
        palette.open(null, '')
        await type('com')
        key({ key: 'Escape' })
        key({ key: 'Escape' })
        timer.run()
        await settle()
        expect(dialog().open).toBe(false)
    })

    test('a new opening starts with an empty query', async () => {
        palette.open(null, '')
        await type('com')
        key({ key: 'Escape' })
        key({ key: 'Escape' })
        palette.open(null, '')
        expect(field().value).toBe('')
        expect(shown()[0]).toBe('# Commands')
    })
})

// Issue 138: the commands of the theme (DES-10) choose through the controls
// of the header, so the palette, the panel and the select share one function.
describe('the commands of the theme', () => {
    const CHOICES = `
        <fieldset><input type="radio" name="appearance-design" value="aurora" data-design-choice checked>
        <input type="radio" name="appearance-design" value="signal" data-design-choice></fieldset>`

    test('a page with the switch of the theme offers a command per other theme', async () => {
        document.querySelector('header')?.insertAdjacentHTML('beforeend', CHOICES)
        palette.open(null, '')
        await type('>theme')
        expect(shown()).toEqual(['# Commands', 'Switch to the light mode', 'Theme: Signal'])
        palette.close()
        document.documentElement.dataset['design'] = 'signal'
        palette.open(null, '')
        await type('>theme')
        expect(shown()).toEqual(['# Commands', 'Switch to the light mode', 'Theme: Aurora'])
    })

    test('a page with no switch of the theme offers none', async () => {
        palette.open(null, '')
        await type('>signal')
        expect(shown()).toEqual([])
    })

    test('a command of a theme picks its choice in the header', async () => {
        document.querySelector('header')?.insertAdjacentHTML('beforeend', CHOICES)
        const picked: string[] = []
        for (const choice of document.querySelectorAll<HTMLInputElement>('[data-design-choice]')) {
            choice.addEventListener('change', () => picked.push(choice.value))
        }
        const own = createPalette(document, { search, timer })
        own.open(null, '')
        await type('>signal')
        key({ key: 'Enter' })
        await settle()
        expect(picked).toEqual(['signal'])
        expect(document.querySelector<HTMLInputElement>('[value="signal"]')?.checked).toBe(true)
    })
    test('the folders command clicks the Folders button of the header, after the palette closed (issue 211)', async () => {
        const clicked: string[] = []
        const control = document.querySelector('header')
        control?.insertAdjacentHTML(
            'beforeend',
            '<a href="/-/folders" data-folders-link id="folders">Folders</a>'
        )
        document.querySelector('#folders')?.addEventListener('click', () => {
            clicked.push(dialog().open ? 'palette open' : 'palette closed')
        })
        const own = createPalette(document, { search, timer })
        own.open(null, '')
        await type('>folders')
        key({ key: 'Enter' })
        await settle()
        expect(clicked).toEqual(['palette closed'])
    })
})

// The events of the analytics (issue 276): how often readers open the palette,
// what share of the searches finds nothing, and which group they pick.
describe('the analytics (AN-07)', () => {
    let events: [name: string, options: Record<string, unknown>][]

    /** The searches and the choices so far, with their properties. */
    const sent = (): [string, unknown][] =>
        events
            .filter(([name]) => name !== 'palette_opened')
            .map(([name, options]) => [name, options['props']])

    beforeEach(() => {
        events = []
        Object.assign(window, {
            plausible: (name: string, options: Record<string, unknown>) => {
                events.push([name, options])
            }
        })
        window.happyDOM.setURL('https://notes.dsebastien.net/-/search?q=secret#part')
    })

    /** The pause after the last key, then the time before the event of the search. */
    const wait = async (): Promise<void> => {
        for (let turn = 0; turn < 3; turn += 1) {
            timer.run()
            await settle()
        }
    }

    test('an opening sends its trigger, one time', () => {
        document
            .querySelector('main')
            ?.insertAdjacentHTML('beforeend', '<form data-palette-form><input id="home"></form>')
        const control = document.querySelector<HTMLElement>('[data-palette]')
        const openings: [HTMLElement | null, string | undefined][] = [
            [null, '/'],
            [control, 'k'],
            [control, undefined],
            [document.getElementById('home'), undefined]
        ]
        for (const [opener, key] of openings) {
            palette.open(opener, '', key)
            // An opening of the open palette is none.
            palette.open(opener, '', key)
            palette.close()
        }
        expect(events.map(([name, options]) => [name, options['props']])).toEqual(
            ['slash', 'shortcut', 'header', 'home'].map((trigger) => [
                'palette_opened',
                { trigger }
            ])
        )
    })

    test('a search sends its length and its count after a pause, not at each key', async () => {
        palette.open(null, '')
        await type('co')
        await type('com')
        await type('comp ')
        expect(sent()).toEqual([])
        await wait()
        const search = ['palette_search', { query_length: 4, result_count: 2, zero_results: false }]
        expect(sent()).toEqual([search] as [string, unknown][])
        // A space more is the same query, and so is the full text of it.
        await type('comp')
        await ask()
        await wait()
        palette.close()
        expect(sent()).toHaveLength(1)
    })

    test('a search with no title counts the notes of the full text, and says when nothing matches', async () => {
        palette.open(null, '')
        await type('rain')
        await wait()
        expect(asked).toEqual(['rain'])
        expect(sent()).toEqual([
            ['palette_search', { query_length: 4, result_count: 0, zero_results: true }]
        ])
    })

    test('Escape, which empties the field, sends the search before the time is up', async () => {
        palette.open(null, '')
        await type('rain')
        key({ key: 'Enter' })
        await settle()
        expect(status()).toBe('No note matches.')
        key({ key: 'Escape' })
        key({ key: 'Escape' })
        expect(dialog().open).toBe(false)
        expect(sent()).toEqual([
            ['palette_search', { query_length: 4, result_count: 0, zero_results: true }]
        ])
    })

    test('a query of more than 8 words and one with two spaces are the query that is searched', async () => {
        palette.open(null, '')
        await type('co a b c d e f g')
        timer.run()
        await type('co a b  c d e f g h')
        await wait()
        expect(sent()).toEqual([
            ['palette_search', { query_length: 16, result_count: 2, zero_results: false }]
        ])
    })

    test('a query that finds a command and no note is no search', async () => {
        palette.open(null, '')
        await type('random')
        await wait()
        palette.close()
        expect(sent()).toEqual([])
    })

    test('a search that failed, a short query and the commands alone send no search', async () => {
        gate = Promise.reject(new Error('offline'))
        gate.catch(() => undefined)
        palette.open(null, '')
        for (const text of ['rain', 'r', '>graph', '']) {
            await type(text)
            await wait()
        }
        palette.close()
        expect(sent()).toEqual([])
    })

    test('a fast choice sends the search first, then the group and the place in it', async () => {
        palette.open(null, '')
        await type('com')
        key({ key: 'ArrowDown' })
        key({ key: 'Enter' })
        await settle()
        expect(done).toEqual(['go /10+Garden/Compost+tea'])
        expect(sent()).toEqual([
            ['palette_search', { query_length: 3, result_count: 2, zero_results: false }],
            ['palette_selected', { group: 'titles', position: 2 }]
        ])
    })

    test('a choice of the text, of all results and of a command; the row that searches the text is none', async () => {
        palette.open(null, '')
        await type('com')
        await ask()
        expect(sent()).toEqual([])
        option('Rain barrel')?.click()
        await settle()
        palette.open(null, '')
        await type('com')
        option('All results for “com”')?.click()
        await settle()
        palette.open(null, '')
        option('Go to the search page')?.click()
        await settle()
        expect(sent().filter(([name]) => name === 'palette_selected')).toEqual([
            ['palette_selected', { group: 'text', position: 1 }],
            ['palette_selected', { group: 'all', position: 1 }],
            ['palette_selected', { group: 'commands', position: 2 }]
        ])
    })

    test('no event holds the query, a title, a path or the address of the page', async () => {
        palette.open(null, '')
        await type('compost')
        await ask()
        option('Rain barrel')?.click()
        await settle()
        expect(events.map(([name]) => name)).toEqual([
            'palette_opened',
            'palette_search',
            'palette_selected'
        ])
        for (const [, options] of events) {
            expect(options['u']).toBe('https://notes.dsebastien.net/')
            expect(options['interactive']).toBe(false)
            expect(JSON.stringify(options)).not.toMatch(/compost|rain|garden|secret|search\?/iu)
        }
    })

    test('an analytics call that fails, or a page with none, breaks nothing', async () => {
        for (const plausible of [
            undefined,
            () => {
                throw new Error('blocked')
            }
        ]) {
            Object.assign(window, { plausible })
            palette.open(null, '', '/')
            await type('com')
            key({ key: 'Enter' })
            await settle()
        }
        expect(done).toHaveLength(2)
    })
})

// The notes that the reader opened from the palette (issue 279): the last 5,
// kept in the browser, above the commands when the field is empty.
describe('the recent notes', () => {
    /** The answer of the site for each note: true for one that left it. */
    let gone: Set<string>
    let checked: string[]

    const own = (): Palette =>
        createPalette(document, {
            search,
            actions,
            timer,
            gone: (path) => {
                checked.push(path)
                return Promise.resolve(gone.has(path))
            }
        })

    beforeEach(() => {
        gone = new Set()
        checked = []
        palette = own()
    })

    /** The rows of the group of the recent notes. */
    const recent = (): string[] => {
        const lines = shown()
        if (lines[0] !== '# Recent notes') return []
        return lines.slice(1, lines.indexOf('# Commands'))
    }

    const openNote = async (query: string, title: string): Promise<void> => {
        palette.open(null, '')
        await type(query)
        if (option(title) === undefined) await ask()
        option(title)?.click()
        await settle()
    }

    test('a note opened from the palette is the first row at the next opening, with no double', async () => {
        await openNote('co', 'Compost basics')
        await openNote('com', 'Rain barrel')
        palette.open(null, '')
        expect(recent()).toEqual(['Rain barrel', 'Compost basics'])
        expect(active()).toBe('Rain barrel')
        expect(checked).toEqual([])
        palette.close()
        await openNote('co', 'Compost basics')
        // Another page reads them from the storage of the browser.
        document.querySelector('dialog')?.remove()
        palette = own()
        palette.open(null, '')
        expect(recent()).toEqual(['Compost basics', 'Rain barrel'])
        expect(option('Compost basics')?.querySelector('.badge')?.textContent).toBe(
            'Permanent note'
        )
    })

    test('an alias is kept with the title of its note', async () => {
        await openNote('co', 'Compost tea')
        palette.open(null, '')
        expect(recent()).toEqual(['Liquid fertiliser'])
    })

    test('holds 5 rows at most, and only for an empty field', async () => {
        window.localStorage.setItem(
            'palette-recent',
            JSON.stringify([1, 2, 3, 4, 5].map((at) => [`/n${String(at)}`, `Note ${String(at)}`]))
        )
        await openNote('co', 'Compost basics')
        palette.open(null, '')
        expect(recent()).toEqual(['Compost basics', 'Note 1', 'Note 2', 'Note 3', 'Note 4'])
        await type('>')
        expect(shown()[0]).toBe('# Commands')
        await type('co')
        expect(shown()[0]).toBe('# Titles')
    })

    test('a row opens its note with the keyboard, as the other rows, in a named group', async () => {
        await openNote('co', 'Compost basics')
        done = []
        palette.open(null, '')
        key({ key: 'Enter' })
        await settle()
        expect(checked).toEqual(['/10+Garden/Compost+basics'])
        expect(done).toEqual(['go /10+Garden/Compost+basics'])
        expect(dialog().open).toBe(false)
    })

    test('a note that left the site leads to no dead page: the row goes, and the line says it', async () => {
        await openNote('co', 'Compost basics')
        done = []
        gone.add('/10+Garden/Compost+basics')
        palette.open(null, '')
        key({ key: 'Enter' })
        await settle()
        expect(done).toEqual([])
        expect(dialog().open).toBe(true)
        expect(recent()).toEqual([])
        expect(status()).toBe('This note is no longer on the site.')
        expect(window.localStorage.getItem('palette-recent')).toBe('[]')
    })

    test('a palette that closes during the check opens nothing', async () => {
        await openNote('co', 'Compost basics')
        done = []
        palette.open(null, '')
        key({ key: 'Enter' })
        palette.close()
        await settle()
        expect(done).toEqual([])
    })

    test('a broken storage, or an address of another site in it, shows no row and breaks nothing', async () => {
        for (const stored of [
            '{',
            '7',
            JSON.stringify([
                null,
                ['/n'],
                ['//evil.example/', 'Evil'],
                ['https://evil.example', 'E'],
                ['/a', 3]
            ])
        ]) {
            window.localStorage.setItem('palette-recent', stored)
            palette.open(null, '')
            expect(recent()).toEqual([])
            palette.close()
        }
        Object.defineProperty(window, 'localStorage', {
            get: () => {
                throw new Error('blocked')
            }
        })
        await openNote('co', 'Compost basics')
        expect(done).toEqual(['go /10+Garden/Compost+basics'])
    })
})
