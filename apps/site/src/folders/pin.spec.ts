import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { FOLDERS_DATA_PATH, FOLDERS_PATH } from '@dsebastien-website/resolver'
import { Window } from 'happy-dom'
import { modeScript } from '../mode.ts'
import { FOLDERS_LIST } from './drawer.ts'
import { PIN_KEY, PIN_OFF, PIN_ON, pinnedHeadScript, WIDE_QUERY } from './pin.ts'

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

    test('the drawer reads the folder list that the site writes', () => {
        expect(FOLDERS_LIST).toBe(FOLDERS_DATA_PATH)
        expect(FOLDERS_PATH).toBe('/-/folders')
    })
})
