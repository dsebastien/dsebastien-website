import { describe, expect, test } from 'bun:test'
import { phoneSheets } from './sheet-mode.ts'

// The sheets of a note page are on in a phone (issues 141 and 187): the More
// button, which the style sheet shows below the small breakpoint only, says so.

/** A page with a More button of this width, or with none. */
function pageWith(width: number | undefined): Document {
    return {
        querySelector: (selector: string) =>
            selector === '[data-more]' && width !== undefined ? { offsetWidth: width } : null
    } as unknown as Document
}

describe('the sheets of a phone', () => {
    test('are on when the More button has a box', () => {
        expect(phoneSheets(pageWith(44))).toBe(true)
    })

    test('are off when the More button is hidden, as from 640 px, or missing', () => {
        expect(phoneSheets(pageWith(0))).toBe(false)
        expect(phoneSheets(pageWith(undefined))).toBe(false)
    })
})
