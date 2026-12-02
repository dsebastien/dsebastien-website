import { describe, expect, test } from 'bun:test'
import { readCleanedCanvas, shownCanvas } from './cleaned.ts'

// The cleaned canvas as the build reads it (issue 165, D5): the tool wrote it
// (section "The cleaned canvas" of the canonical form), and the build filters
// it again on the state of its own manifest.

const STORED = JSON.stringify({
    edges: [{ fromNode: 't', id: 'e1', label: 'costs', toNode: 'f' }],
    nodes: [
        { height: 60, id: 't', text: 'Sow\nbeans', type: 'text', width: 200, x: 0, y: 0 },
        {
            color: '4',
            file: '10 Garden/Plans.md',
            height: 60,
            id: 'f',
            subpath: '#Costs',
            type: 'file',
            width: 200,
            x: 0,
            y: 100
        },
        { height: 60, id: 'w', type: 'withheld', width: 200, x: 300, y: 100 },
        {
            height: 60,
            id: 'l',
            type: 'link',
            url: 'https://example.org/a',
            width: 200,
            x: 0,
            y: 200
        },
        { height: 300, id: 'g', label: 'North', type: 'group', width: 600, x: -20, y: -20 }
    ]
})

describe('the cleaned canvas of the content store', () => {
    test('reads every kind of node and the edges', () => {
        const canvas = readCleanedCanvas(STORED)

        expect(canvas.nodes.map((node) => node.type)).toEqual([
            'text',
            'file',
            'withheld',
            'link',
            'group'
        ])
        expect(canvas.edges).toEqual([{ fromNode: 't', id: 'e1', label: 'costs', toNode: 'f' }])
    })

    test.each([
        ['not JSON', '{'],
        ['no list of nodes', '{"edges":[]}'],
        [
            'a key of no kind',
            '{"edges":[],"nodes":[{"id":"a","type":"text","text":"","x":0,"y":0,"width":1,"height":1,"background":"x.png"}]}'
        ],
        [
            'a node of a plugin',
            '{"edges":[],"nodes":[{"id":"a","type":"mindmap","x":0,"y":0,"width":1,"height":1}]}'
        ],
        [
            'a withheld card with a file',
            '{"edges":[],"nodes":[{"id":"a","type":"withheld","file":"A.md","x":0,"y":0,"width":1,"height":1}]}'
        ],
        [
            'a place that is not whole',
            '{"edges":[],"nodes":[{"id":"a","type":"text","text":"","x":0.5,"y":0,"width":1,"height":1}]}'
        ],
        [
            'an edge to no node',
            '{"edges":[{"id":"e","fromNode":"a","toNode":"b"}],"nodes":[{"id":"a","type":"text","text":"","x":0,"y":0,"width":1,"height":1}]}'
        ],
        [
            'an image behind a group that is not a text',
            '{"edges":[],"nodes":[{"id":"g","type":"group","background":1,"x":0,"y":0,"width":1,"height":1}]}'
        ],
        [
            'a style of the image of a group of no form',
            '{"edges":[],"nodes":[{"id":"g","type":"group","background":"a.png","backgroundStyle":"tile","x":0,"y":0,"width":1,"height":1}]}'
        ],
        [
            'a style of the image of a group with no image',
            '{"edges":[],"nodes":[{"id":"g","type":"group","backgroundStyle":"cover","x":0,"y":0,"width":1,"height":1}]}'
        ],
        [
            'an image behind a card that is not a group',
            '{"edges":[],"nodes":[{"id":"a","type":"withheld","background":"a.png","x":0,"y":0,"width":1,"height":1}]}'
        ],
        [
            'an edge with a side of no form',
            '{"edges":[{"id":"e","fromNode":"a","toNode":"a","fromSide":"up"}],"nodes":[{"id":"a","type":"text","text":"","x":0,"y":0,"width":1,"height":1}]}'
        ]
    ])('refuses a stored canvas with %s: only the tool writes it', (_name, text) => {
        expect(() => readCleanedCanvas(text)).toThrow('is not a cleaned canvas')
    })

    test('the message names no text of the canvas', () => {
        expect(() =>
            readCleanedCanvas(
                '{"edges":[],"nodes":[{"id":"a","type":"file","file":"Secret plan.md"}]}'
            )
        ).toThrow(/^(?!.*Secret)/u)
    })
})

describe('the filter of the build', () => {
    test('a file card whose file the manifest of this build does not show becomes a withheld card with its box alone', () => {
        const shown = shownCanvas(readCleanedCanvas(STORED), () => false)

        expect(shown.nodes[1]).toEqual({
            color: '4',
            height: 60,
            id: 'f',
            type: 'withheld',
            width: 200,
            x: 0,
            y: 100
        })
        expect(JSON.stringify(shown)).not.toContain('Plans')
        expect(JSON.stringify(shown)).not.toContain('Costs')
        // The edges stay: they are text of the canvas itself.
        expect(shown.edges).toHaveLength(1)
    })

    test('a file card whose file the manifest of this build shows stays, with its heading', () => {
        const asked: string[] = []
        const shown = shownCanvas(readCleanedCanvas(STORED), (file) => {
            asked.push(file)
            return true
        })

        expect(asked).toEqual(['10 Garden/Plans.md'])
        expect(shown.nodes[1]).toMatchObject({ file: '10 Garden/Plans.md', subpath: '#Costs' })
    })

    test('a link card with an address that the tool would not show becomes a withheld card', () => {
        const stale = STORED.replace('https://example.org/a', 'https://user:secret@example.org/')
        const shown = shownCanvas(readCleanedCanvas(stale), () => true)

        expect(shown.nodes[3]).toEqual({
            height: 60,
            id: 'l',
            type: 'withheld',
            width: 200,
            x: 0,
            y: 200
        })
    })

    // Issue 179: the image behind a group is drawn only when this build has
    // it as an attachment of the canvas and it is an image.
    const GROUPS = JSON.stringify({
        edges: [],
        nodes: [
            {
                background: 'Attachments/meadow.png',
                backgroundStyle: 'ratio',
                height: 300,
                id: 'a',
                label: 'North',
                type: 'group',
                width: 600,
                x: 0,
                y: 0
            },
            {
                background: 'Private/key.png',
                height: 300,
                id: 'b',
                type: 'group',
                width: 600,
                x: 0,
                y: 400
            }
        ]
    })

    test('a group keeps its image and its style only when the build shows the image', () => {
        const asked: string[] = []
        const shown = shownCanvas(
            readCleanedCanvas(GROUPS),
            () => true,
            (file) => {
                asked.push(file)
                return file === 'Attachments/meadow.png'
            }
        )

        expect(asked).toEqual(['Attachments/meadow.png', 'Private/key.png'])
        expect(shown.nodes[0]).toMatchObject({
            background: 'Attachments/meadow.png',
            backgroundStyle: 'ratio'
        })
        expect(shown.nodes[1]).toEqual({
            height: 300,
            id: 'b',
            type: 'group',
            width: 600,
            x: 0,
            y: 400
        })
    })

    test('a group has no image when the build is not asked about images', () => {
        const shown = shownCanvas(readCleanedCanvas(GROUPS), () => true)

        expect(JSON.stringify(shown)).not.toContain('background')
        expect(shown.nodes[0]).toMatchObject({ label: 'North', type: 'group' })
    })
})
