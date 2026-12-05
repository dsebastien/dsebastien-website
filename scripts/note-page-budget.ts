import { stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { PAGE_BUDGET, pageBudgetReport, pageBudgetWarning } from '../apps/site/src/budgets.ts'

// The note pages of a build above the HTML budget (R57, PERF-20, issue 202):
// one warning per page, with its size with Brotli at quality 11, as the host
// sends it. The build does not run this check: a deploy would pay for it at
// each publication, and its result changes only when a page changes.
//
//   bun run build:site
//   bun run budgets:pages [--dist <folder>]
//
// The folder is the output of a build (`apps/site/dist` by default). A page
// above the budget is a warning, never a failure (R57): the exit code is 0.
// The last line says how many note pages are above the budget.

const ROOT = fileURLToPath(new URL('..', import.meta.url))

const { values } = parseArgs({
    options: {
        dist: { type: 'string', default: join(ROOT, 'apps', 'site', 'dist') }
    }
})

const dist = resolve(values.dist)
const folder = await stat(dist).catch(() => undefined)
if (folder?.isDirectory() !== true) {
    console.error(`no output of a build at ${dist}: run bun run build:site first, or give --dist`)
    process.exit(1)
}

const started = performance.now()
const report = await pageBudgetReport(dist)
for (const page of report.oversized) {
    process.stdout.write(`${pageBudgetWarning(page)}\n`)
}
const seconds = ((performance.now() - started) / 1000).toFixed(1)
const count = report.oversized.length
process.stdout.write(
    `${String(count)} note ${count === 1 ? 'page' : 'pages'} of ${String(report.notePages)} above the HTML budget of ${String(PAGE_BUDGET.htmlBrotli)} bytes with Brotli (R57); ${String(report.measured)} measured at quality 11, in ${seconds} s\n`
)
