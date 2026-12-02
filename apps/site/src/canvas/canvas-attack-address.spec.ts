import { describe, expect, test } from 'bun:test'
import { resolve, type ResolverMap } from '@dsebastien-website/resolver'
import type { PublishedCanvas, PublishedNote, RemovedCanvas } from '../content-store.ts'
import { resolverMapFor } from '../site-files.ts'
import { readCleanedCanvas } from './cleaned.ts'
import { canvasPagesOf, type CanvasBuild } from './canvas-pages.ts'

// Second look at issue 165: the address of a canvas against the address of a
// note, a former path, an alias, and the keys that come from the store.

function note(vaultPath: string, id: string, more: Partial<PublishedNote> = {}): PublishedNote {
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
        ...more
    } as unknown as PublishedNote
}

function canvas(vaultPath: string, id: string, formerPaths: string[] = []): PublishedCanvas {
    return {
        id,
        vaultPath,
        resolverPath: `${vaultPath}.md`,
        path: `/${vaultPath.replaceAll(' ', '+')}`,
        file: `-/canvas/${id}.html`,
        formerPaths: formerPaths.map((path) => `${path}.md`),
        title: 'T',
        firstPublished: '2031-01-01T00:00:00Z',
        lastPublished: '2031-01-01T00:00:00Z',
        links: [],
        attachments: []
    }
}

function mapOf(
    notes: PublishedNote[],
    published: PublishedCanvas[],
    options: { removed?: PublishedNote[]; removedCanvases?: RemovedCanvas[] } = {}
): ResolverMap {
    return JSON.parse(
        JSON.stringify(
            resolverMapFor(notes, [], [], (options.removed ?? []) as never, [], {
                published,
                removed: options.removedCanvases ?? []
            })
        )
    ) as ResolverMap
}

const files = (answer: unknown): string => JSON.stringify(answer)

describe('a note and a canvas that read as the same note', () => {
    const X = 'Garden/Plan.canvas'

    test('the note unpublished later: the canvas has its page back, no stale redirect', () => {
        const map = mapOf([], [canvas(X, 'bbbbbbbbbbbbbbbb')])
        expect(files(resolve('/Garden/Plan.canvas', map))).toContain('-/canvas/')
    })

    test('the note removed and the canvas published: the page of the canvas, not gone', () => {
        const map = mapOf([], [canvas(X, 'bbbbbbbbbbbbbbbb')], {
            removed: [{ vaultPath: `${X}.md`, aliases: [], formerPaths: [] } as never]
        })
        expect(resolve('/Garden/Plan.canvas', map).kind).toBe('page')
    })

    test('the canvas without a page leaves no entry of the map and no redirect', () => {
        const map = mapOf(
            [note(`${X}.md`, 'aaaaaaaaaaaaaaaa')],
            [canvas(X, 'bbbbbbbbbbbbbbbb', ['Old/Plan.canvas'])]
        )
        expect(files(map)).not.toContain('-/canvas/')
        expect(files(map)).not.toContain('bbbbbbbbbbbbbbbb')
        expect(resolve('/Old/Plan.canvas', map).kind).toBe('not-found')
    })

    test('the unpublished canvas with the address of a published note: the note keeps it', () => {
        const map = mapOf([note(`${X}.md`, 'aaaaaaaaaaaaaaaa')], [], {
            removedCanvases: [{ resolverPath: `${X}.md`, formerPaths: [] }]
        })
        expect(files(resolve('/Garden/Plan.canvas', map))).toContain('-/note/aaaaaaaaaaaaaaaa')
    })

    test('a note that differs only by letter case from a canvas: both stay reachable or one answer is chosen', () => {
        const map = mapOf(
            [note('garden/plan.canvas.md', 'aaaaaaaaaaaaaaaa')],
            [canvas(X, 'bbbbbbbbbbbbbbbb')]
        )
        const upper = resolve('/Garden/Plan.canvas', map)
        const lower = resolve('/garden/plan.canvas', map)
        expect(upper.kind).toBe('page')
        expect(lower.kind).toBe('page')
        expect(files(upper)).not.toBe(files(lower))
    })

    test('a former path of a note equal to the address of a canvas: the canvas keeps its page', () => {
        const map = mapOf(
            [
                note('Other/Moved.md', 'aaaaaaaaaaaaaaaa', {
                    formerPaths: ['Garden/Plan.canvas.md']
                })
            ],
            [canvas(X, 'bbbbbbbbbbbbbbbb')]
        )
        expect(resolve('/Garden/Plan.canvas', map).kind).toBe('page')
        expect(files(resolve('/Garden/Plan.canvas', map))).toContain('-/canvas/')
    })

    test('an alias of a note equal to the address of a canvas: the canvas keeps its page', () => {
        const map = mapOf(
            [note('Other/Moved.md', 'aaaaaaaaaaaaaaaa', { aliases: ['Garden/Plan.canvas'] })],
            [canvas(X, 'bbbbbbbbbbbbbbbb')]
        )
        expect(files(resolve('/Garden/Plan.canvas', map))).toContain('-/canvas/')
    })

    test('a former path of a canvas equal to the address of a note: the note keeps it', () => {
        const map = mapOf(
            [note('Garden/Plan.md', 'aaaaaaaaaaaaaaaa')],
            [canvas('Other/Board.canvas', 'bbbbbbbbbbbbbbbb', ['Garden/Plan'])]
        )
        expect(files(resolve('/Garden/Plan', map))).toContain('-/note/aaaaaaaaaaaaaaaa')
    })

    test('two canvases that differ only by letter case: each keeps its own page', () => {
        const map = mapOf(
            [],
            [
                canvas('Garden/Plan.canvas', 'aaaaaaaaaaaaaaaa'),
                canvas('Garden/PLAN.canvas', 'bbbbbbbbbbbbbbbb')
            ]
        )
        expect(files(resolve('/Garden/Plan.canvas', map))).toContain('aaaaaaaaaaaaaaaa')
        expect(files(resolve('/Garden/PLAN.canvas', map))).toContain('bbbbbbbbbbbbbbbb')
    })
})

describe('a lookup by a key that comes from the store is a lookup by an own key', () => {
    const box = { x: 0, y: 0, width: 1, height: 1 }
    const read = (nodes: unknown[], edges: unknown[] = []): unknown =>
        readCleanedCanvas(JSON.stringify({ nodes, edges }), 'the canvas abc')

    test.each(['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf'])(
        'the card type %s is no kind of card',
        (type) => {
            expect(() => read([{ ...box, id: 'a', type }])).toThrow(
                'the canvas abc is not a cleaned canvas'
            )
        }
    )

    test.each(['constructor', '__proto__', 'toString'])(
        'the side, the end and the color %s of an edge are read as text, never as a member',
        (word) => {
            const group = { ...box, id: 'a', type: 'group' }
            for (const key of ['fromSide', 'toSide', 'fromEnd', 'toEnd']) {
                expect(() =>
                    read([group], [{ id: 'e', fromNode: 'a', toNode: 'a', [key]: word }])
                ).toThrow('is not a cleaned canvas')
            }
        }
    )

    test('a node identity such as __proto__ or constructor breaks no page', async () => {
        const own = canvas('Garden/Board.canvas', 'dddddddddddddddd')
        const stored = JSON.stringify({
            edges: [{ id: 'e', fromNode: '__proto__', toNode: 'constructor', label: 'L' }],
            nodes: [
                { ...box, id: '__proto__', type: 'text', text: 'one' },
                { ...box, id: 'constructor', type: 'text', text: 'two', color: '__proto__' },
                { ...box, id: 'toString', type: 'file', file: 'constructor', subpath: '#__proto__' }
            ]
        })
        const build: CanvasBuild = {
            canvases: [own],
            notes: [],
            siteNotes: [],
            readStored: () => Promise.resolve(stored),
            readNote: () => Promise.resolve(''),
            markup: (text) => Promise.resolve(`<p>${text}</p>`)
        }
        const html = (await canvasPagesOf(build)).get(own.vaultPath) ?? ''
        expect(html).toContain('Not published')
        expect(html).not.toContain('[object')
    })

    test('a file card named constructor or __proto__ is a chip', async () => {
        const own = canvas('Garden/Board.canvas', 'dddddddddddddddd')
        const stored = JSON.stringify({
            edges: [],
            nodes: ['constructor', '__proto__', 'toString', 'hasOwnProperty'].map(
                (file, index) => ({
                    ...box,
                    id: `n${String(index)}`,
                    type: 'file',
                    file
                })
            )
        })
        const build: CanvasBuild = {
            canvases: [own],
            notes: [],
            siteNotes: [],
            readStored: () => Promise.resolve(stored),
            readNote: () => Promise.resolve(''),
            markup: (text) => Promise.resolve(`<p>${text}</p>`)
        }
        const html = (await canvasPagesOf(build)).get(own.vaultPath) ?? ''
        expect(html.match(/data-canvas-chip/gu)).toHaveLength(4)
        expect(html).not.toContain('function')
    })
})
