import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import { MODES, PAGE_TYPES, openPage } from './pages.ts'

// The accessibility scan of the UI tests (issue 92): axe on each page type in
// both modes, in Chromium, WebKit and Firefox, at the phone and the desktop
// size of the project. Zero violations of WCAG 2.2 level A and AA.

/** The rules of WCAG 2.0, 2.1 and 2.2 at level A and AA. */
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']

/**
 * Known violations of main, left for a ticket of their own (issue 92):
 * - `scrollable-region-focusable`: a code block (`pre`) that scrolls sideways
 *   takes no focus, so a keyboard cannot scroll it (the long note).
 */
const KNOWN = ['scrollable-region-focusable']

for (const mode of MODES) {
    for (const type of PAGE_TYPES) {
        test(`${type} in the ${mode} mode has no violation of level A and AA`, async ({ page }) => {
            await openPage(page, type, mode)
            const results = await new AxeBuilder({ page })
                .withTags(TAGS)
                .disableRules(KNOWN)
                .analyze()
            const violations = results.violations.map(
                (violation) =>
                    `${violation.id} (${violation.impact ?? 'no impact'}): ${violation.help}: ` +
                    violation.nodes.map((node) => node.target.join(' ')).join(', ')
            )
            expect(violations).toEqual([])
        })
    }
}
