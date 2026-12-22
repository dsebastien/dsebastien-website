import { readFile } from 'node:fs/promises'
import { expect, test, type TestInfo } from '@playwright/test'
import { jsonCanvasFindings } from '../../../packages/testing/src/json-canvas.ts'

// The download of the file of a canvas (issue 189), with real clicks and taps
// in Chromium, WebKit and Firefox, at the phone and the desktop size of their
// project: a plain link with `download`, no script. The browser saves the
// file with the name of the decision of the author (the title of the canvas,
// the host of the site, the day of its last change), and the file is JSON Canvas
// 1.0. The canvases are the fixture canvases of the site of `bun run ui`.

const KINDS = ['canvas', 'canvasImages', 'canvasVideos'] as const

/** The path of the page of a canvas of the fixture site, from UI_PAGES. */
function pageOf(kind: (typeof KINDS)[number]): string {
    const pages: unknown = JSON.parse(process.env['UI_PAGES'] ?? '{}')
    const path: unknown =
        typeof pages === 'object' && pages !== null ? Reflect.get(pages, kind) : undefined
    if (typeof path !== 'string') throw new Error(`UI_PAGES has no page ${kind}`)
    return path
}

function isDesktop(info: TestInfo): boolean {
    return info.project.name.endsWith('-desktop')
}

test.describe('the download of the file of a canvas (issue 189)', () => {
    for (const kind of KINDS) {
        test(`the link of the page saves JSON Canvas 1.0 with its name: ${kind}`, async ({
            page
        }, info) => {
            await page.goto(pageOf(kind), { waitUntil: 'load' })
            const title = (await page.locator('[data-canvas-title]').textContent())?.trim() ?? ''
            const link = page.locator('[data-canvas-download]')
            await expect(link).toBeVisible()
            await expect(link).toHaveText('Download the canvas')
            const waiting = page.waitForEvent('download')
            if (isDesktop(info)) await link.click()
            else await link.tap()
            const file = await waiting
            // WebKit on Linux writes a space of the name as `_` (seen in CI for the pictures).
            const name = file.suggestedFilename().replaceAll('_', ' ')
            expect(name).toMatch(
                new RegExp(
                    `^${title.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')} \\(notes\\.dsebastien\\.net \\d{4}-\\d{2}-\\d{2}\\)\\.canvas$`,
                    'u'
                )
            )
            const text = await readFile(await file.path(), 'utf8')
            expect(jsonCanvasFindings(text)).toEqual([])
            // The page did not move: a download opens no page.
            expect(new URL(page.url()).pathname).toBe(pageOf(kind))
        })
    }
})
