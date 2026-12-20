import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { FOLDERS_DATA_PATH, FOLDERS_PATH } from '@dsebastien-website/resolver'
import { Window } from 'happy-dom'
import { modeScript } from '../mode.ts'
import { FOLDERS_LIST } from './drawer.ts'
import {
    PIN_KEY,
    PIN_OFF,
    PIN_ON,
    pinnedHeadScript,
    WIDE_QUERY,
    WIDTH_DEFAULT,
    WIDTH_KEY,
    WIDTH_MAX,
    WIDTH_MIN,
    WIDTH_PROPERTY
} from './pin.ts'

// What a page keeps for the pinned drawer from the first paint (issue 211,
// slice 2): the head shows the stored pin before any style, and the style
// sheet reserves the place of the drawer on wide screens, so that nothing
// moves when the drawer shows (CLS, R57).

const COMPONENTS = readFileSync(
    fileURLToPath(new URL('../styles/components.css', import.meta.url)),
    'utf8'
).replaceAll('\r\n', '\n')

/** Runs the script of the head on a page with this storage, and gives the page. */
function run(script: string, storage: Record<string, string> | 'broken'): Document {
    const window = new Window()
    const document = window.document as unknown as Document
    const local =
        storage === 'broken'
            ? {
                  getItem: (): never => {
                      throw new Error('denied')
                  }
              }
            : { getItem: (key: string): string | null => storage[key] ?? null }
    runInNewContext(script, {
        document,
        localStorage: local,
        matchMedia: () => ({ matches: false })
    })
    return document
}

describe('the pin of the drawer from the first paint (issue 211, slice 2)', () => {
    test('the head marks the page of a reader who never chose: pinned by default (issue 255)', () => {
        const page = run(pinnedHeadScript, {})
        expect(page.documentElement.hasAttribute('data-folders-pinned')).toBe(true)
    })

    test('the head keeps the choice of a reader who pinned the drawer before', () => {
        const pinned = run(pinnedHeadScript, { [PIN_KEY]: PIN_ON })
        expect(pinned.documentElement.hasAttribute('data-folders-pinned')).toBe(true)
    })

    test('the head does not mark the page of a reader who unpinned the drawer', () => {
        const unpinned = run(pinnedHeadScript, { [PIN_KEY]: PIN_OFF })
        expect(unpinned.documentElement.hasAttribute('data-folders-pinned')).toBe(false)
    })

    test('the head does not fail when the storage is denied, and pins nothing', () => {
        const page = run(pinnedHeadScript, 'broken')
        expect(page.documentElement.hasAttribute('data-folders-pinned')).toBe(false)
    })

    test('is part of the inline script of the head that shows the mode and the theme', () => {
        expect(modeScript).toContain(pinnedHeadScript)
        expect(run(modeScript, {}).documentElement.hasAttribute('data-folders-pinned')).toBe(true)
        const unpinned = run(modeScript, { [PIN_KEY]: PIN_OFF })
        expect(unpinned.documentElement.hasAttribute('data-folders-pinned')).toBe(false)
    })

    test('the style sheet reserves the place of the drawer at the width where the drawer can be pinned', () => {
        const width = /\(width >= ([0-9.]+rem)\)/u.exec(WIDE_QUERY)?.[1]
        expect(width).toBeDefined()
        const rule = new RegExp(
            `@media \\(width >= ${width ?? ''}\\) \\{[^@]*?:root\\[data-folders-pinned\\]:not\\(\\[data-folders-page\\]\\) body`,
            'u'
        )
        expect(COMPONENTS).toMatch(rule)
        // The note layout counts the drawer, so the text keeps its column (CLS and no narrowing).
        expect(COMPONENTS).toContain(
            ':root[data-folders-pinned]:not([data-folders-page]):not([data-reader]) .note-layout'
        )
    })

    test('the head gives the page the width that the reader chose, in rem (issue 292)', () => {
        for (const width of [String(WIDTH_MIN), '24.5', String(WIDTH_MAX)]) {
            const page = run(pinnedHeadScript, { [WIDTH_KEY]: width })
            expect(page.documentElement.style.getPropertyValue(WIDTH_PROPERTY)).toBe(`${width}rem`)
            expect(page.documentElement.hasAttribute('data-folders-pinned')).toBe(true)
        }
        // The width counts for a pinned drawer only: an unpin keeps it for the next pin.
        const unpinned = run(pinnedHeadScript, { [PIN_KEY]: PIN_OFF, [WIDTH_KEY]: '20' })
        expect(unpinned.documentElement.hasAttribute('data-folders-pinned')).toBe(false)
    })

    test('the head gives no width for a reader who never chose, nor for a stored value it cannot use', () => {
        const bad = ['', 'wide', '13.9', '32.1', '-20', 'Infinity', '1e9']
        for (const storage of [{}, ...bad.map((width) => ({ [WIDTH_KEY]: width }))]) {
            const page = run(pinnedHeadScript, storage)
            expect(page.documentElement.style.getPropertyValue(WIDTH_PROPERTY)).toBe('')
            // A width that cannot be used never costs the pin.
            expect(page.documentElement.hasAttribute('data-folders-pinned')).toBe(true)
        }
        const denied = run(pinnedHeadScript, 'broken')
        expect(denied.documentElement.style.getPropertyValue(WIDTH_PROPERTY)).toBe('')
    })

    test('the style sheet reads the chosen width once, clamps it to the free space, and gives it to the page (issue 292)', () => {
        const wide = /\(width >= ([0-9.]+)rem\)/u.exec(WIDE_QUERY)?.[1] ?? ''
        const block = COMPONENTS.slice(COMPONENTS.indexOf(`@media (width >= ${wide}rem) {`))
        // The formatter may cut a long value into lines.
        const flat = block.replaceAll(/\s+/gu, ' ').replaceAll('( ', '(').replaceAll(' )', ')')
        // From the wide width the drawer can only get narrower; one rem more of screen, one more of drawer.
        expect(flat).toContain(
            `--folders-drawer: clamp(${String(WIDTH_MIN)}rem, var(${WIDTH_PROPERTY}, ${String(WIDTH_DEFAULT)}rem), min(${String(WIDTH_MAX)}rem, ${String(WIDTH_DEFAULT)}rem + (100vw - ${wide}rem)));`
        )
        // The reserved place, its column and the rails all read it: nothing moves, nothing overflows.
        expect(block).toMatch(/body \{\s*padding-left: var\(--folders-drawer\);/u)
        expect(block).toMatch(/body::before \{[^}]*width: var\(--folders-drawer\);/u)
        expect(block).toContain(
            '--rail: clamp(18rem, 18rem + (100vw - var(--folders-drawer) - 90rem) * 0.4, 30rem);'
        )
        expect(block.slice(0, block.indexOf('\n}\n'))).not.toContain('18rem;')
    })

    test('the drawer reads the folder list that the site writes', () => {
        expect(FOLDERS_LIST).toBe(FOLDERS_DATA_PATH)
        expect(FOLDERS_PATH).toBe('/-/folders')
    })
})
