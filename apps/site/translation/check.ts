import { findingsOf, type CheckInput } from './check-note.ts'
import { ALL_RULES, type Finding, type Language } from './check-tree.ts'

// The check of a translation: does the result hold the same note as the
// source, in the other language? The contract is in `README.md`. The check
// reads the two texts only and knows nothing of how the translation is made.
//
// It looks two times: at the two trees of the parser of the site, block by
// block (`check-blocks.ts`), and at the bytes of the lines, with no parser
// (`check-lines.ts`).

export type { CheckInput, Finding, Language }

/** What is wrong with a translation. Empty, or only doubts: the translation can be shown. */
export function checkTranslation(input: CheckInput): readonly Finding[] {
    return findingsOf(input, ALL_RULES)
}

/** True when the translation is not shown. */
export function isRefused(findings: readonly Finding[]): boolean {
    return findings.some(({ level }) => level === 'refuse')
}
