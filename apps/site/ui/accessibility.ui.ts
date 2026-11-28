import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import { unexpectedViolations } from './known-violations.ts'
import { MODES, PAGE_TYPES, openPage } from './pages.ts'

// The accessibility scan of the UI tests (issue 92): axe on each page type in
// both modes, in Chromium, WebKit and Firefox, at the phone and the desktop
// size of the project. Zero violations of WCAG 2.2 level A and AA, but the
// known ones of `known-violations.ts`, on their page and elements only.

/** The rules of WCAG 2.0, 2.1 and 2.2 at level A and AA. */
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']

for (const mode of MODES) {
    for (const type of PAGE_TYPES) {
        test(`${type} in the ${mode} mode has no violation of level A and AA`, async ({ page }) => {
            await openPage(page, type, mode)
            const results = await new AxeBuilder({ page }).withTags(TAGS).analyze()
            expect(unexpectedViolations(type, results.violations)).toEqual([])
        })
    }
}
