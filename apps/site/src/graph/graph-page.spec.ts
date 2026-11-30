import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { graphDataOf, graphDataText } from './graph-data.ts'
import { startGraphPage } from './graph-page.ts'

// The start of the graph page (issue 152): a data file or a state that the
// page cannot read gives the message of a failed load, never an empty canvas.
// A DOM test with a fetch that the test gives; the picture is in the UI tests.

const FAILED = 'The graph could not load. Reload the page to try again.'

let window: Window
let document: Document
const saved = new Map<string, unknown>()

beforeEach(() => {
    window = new Window({ url: 'https://notes.dsebastien.net/-/graph' })
    document = window.document as unknown as Document
    document.body.innerHTML = `
        <section data-graph data-graph-data="/-/graph/data.json">
            <canvas data-graph-canvas></canvas>
            <p data-graph-status></p>
        </section>`
})

afterEach(async () => {
    for (const [name, value] of saved) Reflect.set(globalThis, name, value)
    saved.clear()
    await window.happyDOM.close()
})

/** The page loads this text as its data file. */
function serve(text: string): void {
    saved.set('fetch', globalThis.fetch)
    Reflect.set(globalThis, 'fetch', () =>
        Promise.resolve(new Response(text, { headers: { 'content-type': 'application/json' } }))
    )
}

function status(): string {
    return document.querySelector('[data-graph-status]')?.textContent ?? ''
}

const NOTE = { vaultPath: 'Compost.md', path: '/Compost', title: 'Compost' }

describe('the start of the graph page', () => {
    test('says that the graph could not load from a data file of an older form', async () => {
        const data = graphDataOf([NOTE], [])
        serve(JSON.stringify({ ...data, version: 1 }))
        await startGraphPage(document)
        expect(status()).toBe(FAILED)
        expect(document.querySelector('[data-graph]')?.hasAttribute('data-graph-ready')).toBe(false)
    })

    test('says that the graph could not load when the picture cannot start', async () => {
        serve(graphDataText(graphDataOf([NOTE], [])))
        // The canvas of this document cannot draw: the view throws as it starts.
        await startGraphPage(document)
        expect(status()).toBe(FAILED)
        expect(document.querySelector('[data-graph]')?.hasAttribute('data-graph-ready')).toBe(false)
    })
})
