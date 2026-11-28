// The violations of the accessibility scan that main has today (issue 92),
// each left for a ticket of its own. The rule stays on everywhere: a known
// violation passes only on its page type and only on its elements, so the
// same rule on another page or another element still fails.

/** The part of an axe result that the filter reads. */
export interface Violation {
    id: string
    impact?: string | null
    help: string
    nodes: readonly { html: string; target: readonly unknown[] }[]
}

interface Known {
    /** The axe rule. */
    rule: string
    /** The page type where it is known. */
    page: string
    /** True for an element that the known violation names. */
    element: (html: string) => boolean
    /** Why it is known. */
    reason: string
}

export const KNOWN_VIOLATIONS: readonly Known[] = [
    {
        rule: 'scrollable-region-focusable',
        page: 'long',
        element: (html) => /^<pre[\s>]/u.test(html),
        reason: 'a code block (`pre`) that scrolls sideways takes no focus, so a keyboard cannot scroll it'
    }
]

/** The violations of a scan of a page type that are not known, as lines to read. */
export function unexpectedViolations(page: string, violations: readonly Violation[]): string[] {
    return violations
        .filter(
            (violation) =>
                !KNOWN_VIOLATIONS.some(
                    (known) =>
                        known.rule === violation.id &&
                        known.page === page &&
                        violation.nodes.every((node) => known.element(node.html))
                )
        )
        .map(
            (violation) =>
                `${violation.id} (${violation.impact ?? 'no impact'}): ${violation.help}: ` +
                violation.nodes.map((node) => node.target.join(' ')).join(', ')
        )
}
