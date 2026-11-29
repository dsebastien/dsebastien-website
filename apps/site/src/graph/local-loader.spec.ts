import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { startLocalGraph } from './local-loader.ts'

// The loader of the local graph of a note page (issue 52, PAGE-06, R115): the
// key `l` opens and closes the block, never in a field, and never in the
// reader mode, which hides the block (R109). A DOM test, with a fake picture.

let window: Window
let document: Document
let draws = 0

beforeEach(() => {
    window = new Window({ url: 'https://notes.dsebastien.net/10+Garden/Rain+barrel' })
    document = window.document as unknown as Document
    document.body.innerHTML = `
        <input id="field">
        <details data-local-graph><summary>Local graph</summary><canvas></canvas></details>`
    draws = 0
    startLocalGraph(document, () =>
        Promise.resolve(() => {
            draws += 1
        })
    )
})

afterEach(async () => {
    await window.happyDOM.close()
})

function block(): HTMLDetailsElement {
    const found = document.querySelector<HTMLDetailsElement>('details[data-local-graph]')
    if (found === null) throw new Error('no block')
    return found
}

function press(target: EventTarget, key: string): void {
    target.dispatchEvent(
        new window.KeyboardEvent('keydown', { key, bubbles: true }) as unknown as Event
    )
}

describe('the key of the local graph', () => {
    test('`l` opens and closes the block', () => {
        press(document.body, 'l')
        expect(block().open).toBe(true)
        press(document.body, 'l')
        expect(block().open).toBe(false)
    })

    test('`l` in a field is text', () => {
        press(document.getElementById('field') ?? document.body, 'l')
        expect(block().open).toBe(false)
    })

    test('`l` does nothing in the reader mode', () => {
        document.documentElement.dataset['reader'] = 'on'
        press(document.body, 'l')
        expect(block().open).toBe(false)
    })
})

describe('the picture of the local graph', () => {
    test('loads only when the block opens, one time', async () => {
        await new Promise((resolve) => setTimeout(resolve, 10))
        expect(draws).toBe(0)
        block().open = true
        block().dispatchEvent(new window.Event('toggle') as unknown as Event)
        await new Promise((resolve) => setTimeout(resolve, 50))
        block().dispatchEvent(new window.Event('toggle') as unknown as Event)
        await new Promise((resolve) => setTimeout(resolve, 50))
        expect(draws).toBe(1)
    })
})
