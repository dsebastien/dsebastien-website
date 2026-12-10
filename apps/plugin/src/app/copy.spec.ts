import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Window } from 'happy-dom'
import { addCopyButton, NO_COPY, NOT_COPIED, NOTHING_TO_COPY, plainText } from './copy.ts'

// The copy helper of the publication center (issue 196): the plain text of a
// part of the view, and a Copy button with its line. The view of the report
// and of the plan uses it (`view.spec.ts`), the measures too. Invented texts.

let window: Window
let document: Document

beforeEach(() => {
    window = new Window({ url: 'https://vault.example/' })
    document = window.document as unknown as Document
})

afterEach(async () => {
    await window.happyDOM.close()
})

function part(html: string): HTMLElement {
    const root = document.createElement('div')
    root.innerHTML = html
    return root
}

describe('plainText', () => {
    test('a line per block, the text of links, no label of a control', () => {
        const root = part(
            '<div>Report <button>Close</button></div><details><summary>New: 2</summary><div><a href="https://notes.example/A">A.md</a></div><div>B.md</div></details>'
        )
        expect(plainText(root)).toBe('Report\nNew: 2\nA.md\nB.md')
    })

    test('the lines of a closed section, the breaks of a pre and of a br; no part marked out of the copy', () => {
        const root = part(
            `<pre>one\ntwo</pre><p>three<br>four</p><span ${NO_COPY}>Copied.</span><details><summary>Moves: 1</summary><div>C.md → D.md</div></details>`
        )
        expect(plainText(root)).toBe('one\ntwo\nthree\nfour\nMoves: 1\nC.md → D.md')
    })
})

describe('addCopyButton', () => {
    test('copies the text that it is given, as it is, then says so', async () => {
        const written: string[] = []
        const root = part('')
        const { button, copied } = addCopyButton(root, {
            what: 'the measures',
            text: () => 'PERF-01 open: last 120 ms\nPERF-04 publish: not measured',
            clipboard: {
                writeText: (text) => {
                    written.push(text)
                    return Promise.resolve()
                }
            }
        })
        button.click()
        await copied()
        expect(written).toEqual(['PERF-01 open: last 120 ms\nPERF-04 publish: not measured'])
        expect(root.querySelector('[role="status"]')?.textContent).toBe(
            'Copied the measures as text.'
        )
    })

    test('the line goes where it is asked, and says why not in plain words', async () => {
        const warn = spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            const head = part('')
            const panel = part('')
            const empty = addCopyButton(head, { what: 'the report', text: () => '' }, panel)
            empty.button.click()
            expect(head.querySelector('[role="status"]')).toBeNull()
            expect(panel.querySelector('[role="status"]')?.textContent).toBe(NOTHING_TO_COPY)
            const refused = addCopyButton(head, {
                what: 'the report',
                text: () => 'Report',
                clipboard: { writeText: () => Promise.reject(new Error('NotAllowedError')) }
            })
            refused.button.click()
            await refused.copied()
            expect(head.querySelector('[role="status"]')?.textContent).toBe(NOT_COPIED)
            expect(String(warn.mock.calls[0]?.[0])).toContain('NotAllowedError')
        } finally {
            warn.mockRestore()
        }
    })
})
