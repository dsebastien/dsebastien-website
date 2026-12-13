import { describe, expect, test } from 'bun:test'
import { expectNoNotePageScrollsSideways, phoneSite, usePhoneSite } from './mobile-phones.ts'

// The mobile rules on the note pages of the second half of the built fixture
// site at 320 px (issue 91); `mobile-notes-first-half.spec.ts` takes the
// other half. The phones and the site: `mobile-phones.ts`.
usePhoneSite()

describe('the mobile rules (issue 91)', () => {
    test('the site builds and Chrome starts', () => {
        const { exitCode, browser } = phoneSite()
        expect(exitCode).toBe(0)
        expect(browser).toBeDefined()
    })

    test('no note page of the second half scrolls sideways at 320 px', async () => {
        await expectNoNotePageScrollsSideways('second')
    }, 600_000)
})
