import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { Window } from 'happy-dom'
import {
    READER_DEFAULTS,
    READER_KEY,
    READER_SETTINGS_KEY,
    READER_STEPS,
    readerHeadScript,
    readerScript,
    readerSettingsOf
} from './reader.ts'

// The reader mode of a note page (issue 4, R109): a style switch on the same
// HTML. The settings of the reader are read and clamped by one pure function,
// which the script of the head runs before the first paint, and the script
// of the controls runs at the end of the body.

const settingsOf = (stored: string | null): ReturnType<typeof readerSettingsOf> =>
    readerSettingsOf(stored, READER_STEPS, READER_DEFAULTS)

describe('the settings of the reader', () => {
    test('no stored settings give the defaults: the look of the note page', () => {
        expect(settingsOf(null)).toEqual({ family: 'sans', size: 18, leading: 1.75, width: 72 })
    })

    test.each([
        ['text that is no JSON', '{font'],
        ['a JSON value that is no object', '"serif"'],
        ['null', 'null'],
        ['a list', '[20, 2]']
    ])('%s gives the defaults', (_name, stored) => {
        expect(settingsOf(stored)).toEqual(READER_DEFAULTS)
    })

    test('stored settings that are steps are kept', () => {
        const stored = JSON.stringify({ family: 'serif', size: 22, leading: 2, width: 64 })
        expect(settingsOf(stored)).toEqual({ family: 'serif', size: 22, leading: 2, width: 64 })
    })

    test('a value out of the range takes the nearest end, also a huge one', () => {
        const stored = JSON.stringify({ size: 400, leading: -3, width: 1e9 })
        expect(settingsOf(stored)).toEqual({ family: 'sans', size: 24, leading: 1.5, width: 80 })
        const huge = JSON.stringify({ size: 1e300, leading: -1e300, width: Number.MAX_VALUE })
        expect(settingsOf(huge)).toEqual({ family: 'sans', size: 24, leading: 1.5, width: 80 })
    })

    test('a value between two steps takes the nearest step', () => {
        const stored = JSON.stringify({ size: 21.5, leading: 1.6, width: 66 })
        expect(settingsOf(stored)).toMatchObject({ size: 22, leading: 1.5, width: 64 })
    })

    test.each([
        ['a text for a number', { size: '22' }],
        ['no finite number', { size: null, leading: 'Infinity' }],
        ['an unknown font', { family: 'comic' }],
        ['a font of another case', { family: 'Serif' }]
    ])('%s takes the default of that setting', (_name, value) => {
        expect(settingsOf(JSON.stringify(value))).toEqual(READER_DEFAULTS)
    })

    test('each default is one of its steps', () => {
        expect(READER_STEPS.size).toContain(READER_DEFAULTS.size)
        expect(READER_STEPS.leading).toContain(READER_DEFAULTS.leading)
        expect(READER_STEPS.width).toContain(READER_DEFAULTS.width)
        expect(READER_STEPS.family).toContain(READER_DEFAULTS.family)
    })
})

// The style sheet gives each step a value: a step with no rule would change nothing.
describe('the style of the settings', () => {
    test('each step but the default has its rule, and the defaults are the values of the mode', async () => {
        const css = await readFile(new URL('styles/components.css', import.meta.url), 'utf8')
        const names = { size: 'reader-size', leading: 'reader-leading', width: 'reader-width' }
        for (const [name, attribute] of Object.entries(names) as [keyof typeof names, string][]) {
            for (const step of READER_STEPS[name]) {
                const rule = `:root[data-reader][data-${attribute}='${String(step)}'] {`
                expect(css.includes(rule), rule).toBe(step !== READER_DEFAULTS[name])
            }
        }
        const block = css.slice(css.indexOf(':root[data-reader] {'))
        expect(block).toContain('--reader-size: 1.125rem;')
        expect(block).toContain(`--reader-leading: ${String(READER_DEFAULTS.leading)};`)
        expect(block).toContain(`--reader-width: ${String(READER_DEFAULTS.width)}ch;`)
        expect(css).toContain(":root[data-reader][data-reader-font='serif'] .note-text {")
    })

    test('the reader mode keeps the related content, at the width of the text: the lead, the canvases of a folder note, "Read next", the random note, the related notes and the backlinks', async () => {
        const css = await readFile(new URL('styles/components.css', import.meta.url), 'utf8')
        const start = css.indexOf(':root[data-reader]\n    :is(')
        expect(start).toBeGreaterThan(-1)
        const hidden = css.slice(start, css.indexOf('}', start))
        expect(hidden).toContain('[data-type-badge]')
        // The button of the random note stays too (R219); it needs no width of its own.
        expect(hidden).not.toContain('data-random')
        const width = css.slice(
            css.indexOf('}', start),
            css.indexOf('max-width: var(--reader-width)')
        )
        for (const part of [
            '[data-note-lead]',
            '[data-folder-canvases]',
            '[data-read-next]',
            '[data-related]',
            '[data-backlinks]'
        ]) {
            expect(hidden).not.toContain(part)
            // Each takes the width of the text.
            expect(width).toContain(part)
        }
    })
})

describe('the script of the head', () => {
    /** Runs the script of the head with a stored state, as the page does before its first paint. */
    function head(stored: Record<string, string>, failing = false): Record<string, string> {
        const dataset: Record<string, string> = {}
        runInNewContext(readerHeadScript, {
            localStorage: {
                getItem: (key: string) => {
                    if (failing) throw new Error('no storage')
                    return stored[key] ?? null
                }
            },
            document: { documentElement: { dataset } }
        })
        return dataset
    }

    test('turns the reader mode on before the first paint when it is stored', () => {
        const dataset = head({
            [READER_KEY]: 'on',
            [READER_SETTINGS_KEY]: JSON.stringify({ family: 'serif', size: 20 })
        })
        expect(dataset).toEqual({
            reader: 'on',
            readerFont: 'serif',
            readerSize: '20',
            readerLeading: '1.75',
            readerWidth: '72'
        })
    })

    test('leaves the reader mode off with no stored choice, and gives the settings', () => {
        const dataset = head({})
        expect(dataset['reader']).toBeUndefined()
        expect(dataset['readerSize']).toBe('18')
    })

    test('a storage that fails leaves the page as it is', () => {
        expect(head({}, true)).toEqual({})
    })
})

// The controls of the reader mode: the toggle, the key `r`, and the panel of
// the settings. A DOM test: the markup holds the attributes of the title band
// of a note page, and the script runs as the page runs it.
const BAND = `
    <header class="site-header">
        <a href="/">Site</a>
        <button type="button" class="invisible" aria-label="Reader mode" aria-pressed="false"
            data-reader-toggle="header">R</button>
    </header>
    <div class="title-band">
        <h1>Rain barrel</h1>
        <p>
            <span>Created <time>1 May 2026</time></span>
            <span class="actions">
                <button type="button" aria-label="Reader settings" aria-expanded="false"
                    aria-controls="reader-panel" class="invisible" data-reader-settings>S</button>
                <button type="button" class="invisible" aria-label="Reader mode" aria-pressed="false"
                    data-reader-toggle="band">R</button>
                <a href="/-/md/x.md" data-markdown-download>D</a>
            </span>
        </p>
        <div id="reader-panel" data-reader-panel hidden>
            <fieldset><legend>Font</legend>
                <label><input type="radio" name="reader-font" value="sans" data-reader-font> Sans</label>
                <label><input type="radio" name="reader-font" value="serif" data-reader-font> Serif</label>
            </fieldset>
            <fieldset data-reader-step="size"><legend>Text size</legend>
                <button type="button" aria-label="Smaller text" data-reader-change="-1">-</button>
                <output data-reader-unit=" px">18 px</output>
                <button type="button" aria-label="Larger text" data-reader-change="1">+</button>
            </fieldset>
            <fieldset data-reader-step="width"><legend>Column width</legend>
                <button type="button" aria-label="Narrower column" data-reader-change="-1">-</button>
                <output data-reader-unit=" characters">72 characters</output>
                <button type="button" aria-label="Wider column" data-reader-change="1">+</button>
            </fieldset>
        </div>
    </div>
    <main><p id="text">Text</p><input id="field" type="text"></main>`

let window: Window
let document: Document

/** Opens a note page with a stored state, runs the script of the head, then the script of the controls. */
function load(stored: Record<string, string> = {}): void {
    for (const [key, value] of Object.entries(stored)) window.localStorage.setItem(key, value)
    const run = (window as unknown as { eval(code: string): void }).eval.bind(window)
    run(readerHeadScript)
    document.body.innerHTML = BAND
    run(readerScript)
}

function one(selector: string): HTMLElement {
    const element = document.querySelector<HTMLElement>(selector)
    if (element === null) throw new Error(`no ${selector}`)
    return element
}

function root(): DOMStringMap {
    return document.documentElement.dataset
}

function key(name: string, options: { ctrlKey?: boolean; repeat?: boolean } = {}): void {
    const target = document.activeElement ?? document.body
    target.dispatchEvent(
        new window.KeyboardEvent('keydown', {
            key: name,
            bubbles: true,
            cancelable: true,
            ...options
        }) as unknown as Event
    )
}

function stored(): unknown {
    const text = window.localStorage.getItem(READER_SETTINGS_KEY)
    return text === null ? null : JSON.parse(text)
}

beforeEach(() => {
    window = new Window({ url: 'https://notes.dsebastien.net/10+Garden/Rain+barrel', width: 390 })
    document = window.document as unknown as Document
})

afterEach(async () => {
    await window.happyDOM.close()
})

describe('the toggle of the reader mode', () => {
    // The controls keep their place from the first paint (`invisible`, R57):
    // the script only makes them visible, so nothing moves when it runs. The
    // style sheet shows the button of the settings, and the toggle of the
    // header of a phone, only in the reader mode.
    test('show with their script, and say that the mode is not pressed', () => {
        load()
        for (const control of document.querySelectorAll(
            '[data-reader-toggle], [data-reader-settings]'
        )) {
            expect(control.classList.contains('invisible')).toBe(false)
            expect((control as HTMLElement).hidden).toBe(false)
        }
        expect(one('[data-reader-toggle="band"]').getAttribute('aria-pressed')).toBe('false')
        expect(root()['reader']).toBeUndefined()
    })

    test('a click turns the mode on and off, stores it and says that it is pressed', () => {
        load()
        const toggle = one('[data-reader-toggle="band"]')
        toggle.click()
        expect(root()['reader']).toBe('on')
        expect(toggle.getAttribute('aria-pressed')).toBe('true')
        // Both toggles say the same.
        expect(one('[data-reader-toggle="header"]').getAttribute('aria-pressed')).toBe('true')
        expect(window.localStorage.getItem(READER_KEY)).toBe('on')

        toggle.click()
        expect(root()['reader']).toBeUndefined()
        expect(toggle.getAttribute('aria-pressed')).toBe('false')
        expect(window.localStorage.getItem(READER_KEY)).toBeNull()
    })

    test('the toggle of the header leaves the mode, and the focus goes to the toggle of the title band', () => {
        load({ [READER_KEY]: 'on' })
        const header = one('[data-reader-toggle="header"]')
        header.focus()
        header.click()
        expect(root()['reader']).toBeUndefined()
        expect(document.activeElement).toBe(one('[data-reader-toggle="band"]'))
    })

    test('a stored mode shows pressed at the load', () => {
        load({ [READER_KEY]: 'on' })
        expect(root()['reader']).toBe('on')
        expect(one('[data-reader-toggle="band"]').getAttribute('aria-pressed')).toBe('true')
    })

    test('the key r turns it on and off outside a field', () => {
        load()
        key('r')
        expect(root()['reader']).toBe('on')
        key('r')
        expect(root()['reader']).toBeUndefined()
    })

    test('the key r does nothing in a field, with Ctrl, or held down', () => {
        load()
        key('r', { ctrlKey: true })
        key('r', { repeat: true })
        one('#field').focus()
        key('r')
        expect(root()['reader']).toBeUndefined()
    })
})

describe('the panel of the reader settings', () => {
    test('opens with the focus on the current font, and says that it is open', () => {
        load({ [READER_KEY]: 'on' })
        const button = one('[data-reader-settings]')
        button.click()
        expect(one('[data-reader-panel]').hidden).toBe(false)
        expect(button.getAttribute('aria-expanded')).toBe('true')
        expect(document.activeElement).toBe(one('input[value="sans"]'))
    })

    test('Escape closes it and gives the focus back to its button', () => {
        load({ [READER_KEY]: 'on' })
        const button = one('[data-reader-settings]')
        button.click()
        key('Escape')
        expect(one('[data-reader-panel]').hidden).toBe(true)
        expect(button.getAttribute('aria-expanded')).toBe('false')
        expect(document.activeElement).toBe(button)
    })

    test('a click outside closes it; a click inside does not', () => {
        load({ [READER_KEY]: 'on' })
        const panel = one('[data-reader-panel]')
        one('[data-reader-settings]').click()
        one('[aria-label="Larger text"]').click()
        expect(panel.hidden).toBe(false)
        one('#text').click()
        expect(panel.hidden).toBe(true)
    })

    test('a focus that leaves the panel closes it and stays where it went', () => {
        load({ [READER_KEY]: 'on' })
        one('[data-reader-settings]').click()
        const link = one('[data-markdown-download]')
        link.focus()
        expect(one('[data-reader-panel]').hidden).toBe(true)
        expect(document.activeElement).toBe(link)
    })

    test('a font shows on the page and is stored', () => {
        load({ [READER_KEY]: 'on' })
        one('[data-reader-settings]').click()
        one('input[value="serif"]').click()
        expect(root()['readerFont']).toBe('serif')
        expect(stored()).toEqual({ ...READER_DEFAULTS, family: 'serif' })
    })

    test('a step changes its setting, shows its value, and stops at the end of the range', () => {
        load({ [READER_KEY]: 'on' })
        one('[data-reader-settings]').click()
        const larger = one('[aria-label="Larger text"]')
        larger.click()
        expect(root()['readerSize']).toBe('20')
        expect(one('[data-reader-step="size"] output').textContent).toBe('20 px')
        larger.click()
        larger.click()
        larger.click()
        expect(root()['readerSize']).toBe('24')
        expect(larger.getAttribute('aria-disabled')).toBe('true')
        expect(stored()).toMatchObject({ size: 24 })
        one('[aria-label="Smaller text"]').click()
        expect(root()['readerSize']).toBe('22')
        expect(larger.getAttribute('aria-disabled')).toBe('false')
    })

    test('the stored settings show in the panel at the load', () => {
        load({
            [READER_KEY]: 'on',
            [READER_SETTINGS_KEY]: JSON.stringify({ family: 'serif', width: 56 })
        })
        expect((one('input[value="serif"]') as HTMLInputElement).checked).toBe(true)
        expect(one('[data-reader-step="width"] output').textContent).toBe('56 characters')
        expect(one('[aria-label="Narrower column"]').getAttribute('aria-disabled')).toBe('true')
    })

    test('the mode that turns off closes the panel, and the focus goes to the toggle', () => {
        load({ [READER_KEY]: 'on' })
        one('[data-reader-settings]').click()
        key('r')
        expect(root()['reader']).toBe('on')
        // The focus is on a radio of the panel, a field: the key does nothing there.
        one('[aria-label="Larger text"]').focus()
        key('r')
        expect(root()['reader']).toBeUndefined()
        expect(one('[data-reader-panel]').hidden).toBe(true)
        expect(document.activeElement).toBe(one('[data-reader-toggle="band"]'))
    })
})
