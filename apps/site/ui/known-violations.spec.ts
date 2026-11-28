import { describe, expect, test } from 'bun:test'
import { unexpectedViolations, type Violation } from './known-violations.ts'

const pre: Violation = {
    id: 'scrollable-region-focusable',
    impact: 'serious',
    help: 'Scrollable region must have keyboard access',
    nodes: [{ html: '<pre class="code"><code>…</code></pre>', target: ['pre'] }]
}

describe('the known violations of the accessibility scan', () => {
    test('pass on their page type, on their elements only', () => {
        expect(unexpectedViolations('long', [pre])).toEqual([])
    })

    test('fail on another page type', () => {
        expect(unexpectedViolations('short', [pre])).toHaveLength(1)
    })

    test('fail when one element of the rule is not theirs', () => {
        const div = { html: '<div class="table">', target: ['div.table'] }
        const mixed = { ...pre, nodes: [...pre.nodes, div] }
        expect(unexpectedViolations('long', [mixed])).toEqual([
            'scrollable-region-focusable (serious): Scrollable region must have keyboard access: pre, div.table'
        ])
    })

    test('fail for any other rule', () => {
        const contrast = { ...pre, id: 'color-contrast' }
        expect(unexpectedViolations('long', [contrast])).toHaveLength(1)
    })
})
