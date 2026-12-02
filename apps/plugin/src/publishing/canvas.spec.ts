import { describe, expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'
import { cleanCanvas, readCanvas } from './canvas.ts'
import { LinkIndex } from './links.ts'
import type { NoteLink } from './links.ts'

// The cleaned canvas (documentation/Canonical Form.md, section "Canvases").
// The Rust implementation reads the same cases (`cli/src/canvas.rs`).
const CASES = fileURLToPath(new URL('../../../../fixtures/canonical/canvas.json', import.meta.url))

interface Case {
    name: string
    path: string
    text?: string
    hex?: string
    held?: true
    cleaned?: string
    links?: NoteLink[]
    attachments?: NoteLink[]
    withheld?: string[]
}

// The file is test data of this repository. The cast is the boundary: a wrong
// shape fails the tests that read it.
const shared = (await Bun.file(CASES).json()) as {
    files: string[]
    guarded: string[]
    published: string[]
    cases: Case[]
}

const context = {
    files: new Set(shared.files),
    guarded: new Set(shared.guarded),
    published: new Set(shared.published),
    index: new LinkIndex(shared.files)
}

function bytesOf(entry: Case): Uint8Array {
    return entry.hex === undefined
        ? new TextEncoder().encode(entry.text ?? '')
        : Buffer.from(entry.hex, 'hex')
}

describe('cleaned canvas', () => {
    test.each(shared.cases.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
        const read = readCanvas(bytesOf(entry))
        if (entry.held === true) {
            expect('held' in read).toBe(true)
            return
        }
        if ('held' in read) {
            throw new Error(`the canvas is held: ${read.held}`)
        }
        const cleaned = cleanCanvas(read, entry.path, context)
        expect(cleaned.cleaned).toBe(entry.cleaned ?? '')
        expect(cleaned.targets.links).toEqual(entry.links ?? [])
        expect(cleaned.targets.files).toEqual(entry.attachments ?? [])
        expect(cleaned.withheld).toEqual(entry.withheld ?? [])
    })

    test('the shared file has canvases that are held, and canvases with withheld cards', () => {
        expect(shared.cases.filter((entry) => entry.held === true).length).toBeGreaterThan(20)
        expect(
            shared.cases.filter((entry) => (entry.withheld ?? []).length > 0).length
        ).toBeGreaterThan(5)
    })

    // The heart of issue 161: no path, no heading and no name of a note
    // that is not published, or of a file under a guard, is in a cleaned
    // canvas through a card or a group. A text card keeps the text of the
    // author, as a cleaned note does.
    test('holds no file, no heading and no image of a group of a withheld card', () => {
        let checked = 0
        for (const entry of shared.cases) {
            const cleaned = entry.cleaned ?? ''
            for (const file of entry.withheld ?? []) {
                expect(cleaned).not.toContain(`"file": ${JSON.stringify(file)}`)
                checked += 1
            }
            for (const mark of ['"file": "Private/', '"file": "Denied/', '#Costs', '#Beans']) {
                expect(cleaned).not.toContain(mark)
            }
            expect(cleaned).not.toContain('"background')
            expect(cleaned).not.toContain('styleAttributes')
        }
        expect(checked).toBeGreaterThan(15)
    })
})
