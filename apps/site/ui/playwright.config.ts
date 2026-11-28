import { defineConfig, type Project } from '@playwright/test'
import { SIZES, type SizeName } from './pages.ts'

// The UI tests of the site (issue 92). `bun run ui` builds and serves the
// fixture site and runs this suite on it; never run `playwright test` alone.
// A project is one engine at one size:
// - the screenshots: Chromium and WebKit, at the phone, the tablet and the
//   desktop size (`screenshots.ui.ts`);
// - the behavior and the accessibility scan: Chromium, WebKit and Firefox at
//   the phone and the desktop size (`behavior.ui.ts`, `accessibility.ui.ts`).
// The screenshots are kept next to the suite, one folder per project.

const BASE_URL = process.env['UI_BASE_URL']
if (BASE_URL === undefined) {
    throw new Error('run the UI tests with `bun run ui`: it builds and serves the fixture site')
}

/** One engine at one size. Firefox has no mobile emulation: its phone is a narrow window with touch. */
function project(engine: 'chromium' | 'webkit' | 'firefox', size: SizeName): Project {
    const { width, height, phone } = SIZES[size]
    // The tablet size has the screenshots only; Firefox has no screenshots.
    const ignore =
        size === 'tablet'
            ? /(behavior|accessibility)\.ui\.ts$/u
            : engine === 'firefox'
              ? /screenshots\.ui\.ts$/u
              : []
    return {
        name: `${engine}-${size}`,
        testIgnore: ignore,
        use: {
            browserName: engine,
            viewport: { width, height },
            deviceScaleFactor: 1,
            hasTouch: phone,
            ...(engine === 'firefox' ? {} : { isMobile: phone })
        }
    }
}

export default defineConfig({
    testDir: '.',
    testMatch: /\.ui\.ts$/u,
    outputDir: '../../../.cache/ui/results',
    snapshotPathTemplate: '{testDir}/__screenshots__/{projectName}/{arg}{ext}',
    fullyParallel: true,
    forbidOnly: process.env['CI'] !== undefined,
    retries: 0,
    timeout: 60_000,
    reporter: [['list'], ['html', { outputFolder: '../../../.cache/ui/report', open: 'never' }]],
    expect: {
        toHaveScreenshot: {
            // The same image, browsers and fonts draw the same pixels: this
            // only absorbs a few pixels of smoothing. A part that moves by a few
            // pixels, hides or changes size changes far more (section 18.10 of
            // the spec v2).
            maxDiffPixels: 20,
            threshold: 0.05,
            animations: 'disabled',
            caret: 'hide',
            scale: 'css'
        }
    },
    use: {
        baseURL: BASE_URL,
        reducedMotion: 'reduce',
        timezoneId: 'UTC',
        locale: 'en-US',
        trace: 'retain-on-failure'
    },
    projects: (['chromium', 'webkit', 'firefox'] as const).flatMap((engine) =>
        (['phone', 'tablet', 'desktop'] as const)
            .filter((size) => engine !== 'firefox' || size !== 'tablet')
            .map((size) => project(engine, size))
    )
})
