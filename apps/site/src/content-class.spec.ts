import { describe, expect, test } from 'bun:test'
import { resolve } from '@dsebastien-website/resolver'
import type { PublishedCanvas, PublishedNote } from './content-store.ts'
import { contentClassOf } from './content-class.ts'
import { resolverMapFor } from './site-files.ts'

// The content class of a page (AI-02, R179, issue 273; R182, issue 274). The
// note types are invented names.

const TYPES = { thirdParty: ['verses', 'quotes'], allRightsReserved: [] }
/** A list of each class, and a type on both lists. */
const BOTH = { thirdParty: ['verses', 'quotes'], allRightsReserved: ['manuals', 'quotes'] }

function note(vaultPath: string, noteType?: string): PublishedNote {
    const id = vaultPath.replaceAll(/\W/gu, '').toLowerCase().padEnd(16, '0').slice(0, 16)
    return {
        id,
        vaultPath,
        path: `/${vaultPath.slice(0, -3).replaceAll(' ', '+')}`,
        file: `-/note/${id}.html`,
        markdownFile: `-/md/${id}.md`,
        aliases: [],
        formerPaths: [],
        title: 'T',
        firstPublished: '2031-01-01T00:00:00Z',
        lastPublished: '2031-01-01T00:00:00Z',
        links: [],
        attachments: [],
        ...(noteType === undefined
            ? {}
            : { noteType: { name: noteType, displayName: noteType.toUpperCase() } })
    }
}

const board: PublishedCanvas = {
    id: 'bbbbbbbbbbbbbbbb',
    vaultPath: 'Board.canvas',
    resolverPath: 'Board.canvas.md',
    path: '/Board.canvas',
    file: '-/canvas/bbbbbbbbbbbbbbbb.html',
    markdownFile: '-/md/bbbbbbbbbbbbbbbb.md',
    formerPaths: [],
    title: 'T',
    firstPublished: '2031-01-01T00:00:00Z',
    lastPublished: '2031-01-01T00:00:00Z',
    links: [],
    attachments: []
}

describe('the content class of a note', () => {
    test.each([
        ['a listed type', 'verses', 'third-party'],
        ['another listed type', 'quotes', 'third-party'],
        ['a type that is not listed', 'essays', 'own'],
        ['a type that only looks like a listed one', 'verses-2', 'own'],
        ['no type', undefined, 'own']
    ] as const)('is %s: %s', (_name, type, expected) => {
        expect(contentClassOf(type, TYPES)).toBe(expected)
    })

    test('is the text of the author when the list is empty', () => {
        expect(contentClassOf('verses', { thirdParty: [], allRightsReserved: [] })).toBe('own')
    })

    test.each([
        ['a type of the second list', 'manuals', 'all-rights-reserved'],
        ['a type of both lists: the content of other people wins', 'quotes', 'third-party'],
        ['a type of the first list only', 'verses', 'third-party'],
        ['a type of no list', 'essays', 'own'],
        ['no type', undefined, 'own']
    ] as const)('with both lists, is %s: %s (R182)', (_name, type, expected) => {
        expect(contentClassOf(type, BOTH)).toBe(expected)
    })
})

describe('the content class in the resolver map', () => {
    const map = resolverMapFor(
        [note('Ode.md', 'verses'), note('Essay.md', 'essays'), note('Loose.md')],
        [],
        [],
        [],
        [],
        { published: [board], removed: [] },
        true,
        TYPES
    )

    test('marks the page and the Markdown entry of the listed notes only', () => {
        expect(map).not.toHaveProperty('thirdParty')
        expect(resolve('/Ode', map)).toMatchObject({ kind: 'page', contentClass: 'third-party' })
        expect(resolve('/-/md/Ode.md', map)).toMatchObject({
            kind: 'file',
            contentClass: 'third-party'
        })
    })

    test('leaves a note of another type, a note with no type, a canvas and a generated page', () => {
        for (const path of ['/Essay', '/Loose', '/Board.canvas', '/-/search', '/-/stats', '/']) {
            expect(resolve(path, map)).toMatchObject({ kind: 'page' })
            expect(resolve(path, map)).not.toHaveProperty('contentClass')
        }
        for (const path of ['/-/md/Essay.md', '/-/md/Loose.md', '/-/md/Board.canvas.md']) {
            expect(resolve(path, map)).not.toHaveProperty('contentClass')
        }
    })

    test('adds a few bytes for each listed note: 2 on its page and 18 on its Markdown entry', () => {
        const none = resolverMapFor([note('Ode.md', 'verses')])
        const some = resolverMapFor(
            [note('Ode.md', 'verses')],
            [],
            [],
            [],
            [],
            undefined,
            false,
            TYPES
        )
        expect(JSON.stringify(some).length - JSON.stringify(none).length).toBe(
            './'.length + ',"contentClass":"third-party"'.length
        )
    })

    test('marks a note of the second list with its own class, on its page and on its Markdown entry (R182)', () => {
        const both = resolverMapFor(
            [note('Manual.md', 'manuals'), note('Quote.md', 'quotes')],
            [],
            [],
            [],
            [],
            undefined,
            false,
            BOTH
        )
        expect(resolve('/Manual', both)).toMatchObject({
            kind: 'page',
            contentClass: 'all-rights-reserved'
        })
        expect(resolve('/-/md/Manual.md', both)).toMatchObject({
            kind: 'file',
            contentClass: 'all-rights-reserved'
        })
        expect(resolve('/Quote', both)).toMatchObject({ kind: 'page', contentClass: 'third-party' })
        const none = resolverMapFor([note('Manual.md', 'manuals')])
        const one = resolverMapFor(
            [note('Manual.md', 'manuals')],
            [],
            [],
            [],
            [],
            undefined,
            false,
            BOTH
        )
        expect(JSON.stringify(one).length - JSON.stringify(none).length).toBe(
            '././'.length + ',"contentClass":"all-rights-reserved"'.length
        )
    })

    test('has no mark without a list', () => {
        const plain = resolverMapFor([note('Ode.md', 'verses')])
        expect(resolve('/Ode', plain)).not.toHaveProperty('contentClass')
    })
})
