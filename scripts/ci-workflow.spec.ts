import { describe, expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'
import { UI_CONTAINER_IMAGE } from './ui-container.ts'

// Acceptance criteria of issue 16: a CI workflow runs the type check, the lint,
// the tests and the format check on each push, and fails when one fails. The
// Astro check is part of the checks.
const WORKFLOW = fileURLToPath(new URL('../.github/workflows/ci.yml', import.meta.url))

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function readWorkflow(): Promise<Record<string, unknown>> {
    const workflow: unknown = Bun.YAML.parse(await Bun.file(WORKFLOW).text())
    if (!isRecord(workflow)) {
        throw new Error('ci.yml is not a mapping')
    }
    return workflow
}

function readJobs(workflow: Record<string, unknown>): Record<string, unknown>[] {
    const jobs = workflow['jobs']
    if (!isRecord(jobs)) {
        throw new Error('ci.yml has no jobs')
    }
    return Object.values(jobs).filter(isRecord)
}

function readSteps(job: Record<string, unknown>): Record<string, unknown>[] {
    const steps = job['steps']
    return Array.isArray(steps) ? steps.filter(isRecord) : []
}

/** The step of the UI tests: one part of four (R160). */
const UI_TESTS = 'bun run ui --shard=${{ matrix.part }}/4'

async function readCommands(): Promise<string[]> {
    const jobs = readJobs(await readWorkflow())
    return jobs
        .flatMap(readSteps)
        .map((step) => step['run'])
        .filter((run) => typeof run === 'string')
        .map((run) => run.trim())
}

describe('CI workflow', () => {
    test('runs on each push, on every branch', async () => {
        const workflow = await readWorkflow()
        const triggers = workflow['on']
        if (!isRecord(triggers)) {
            throw new Error('ci.yml has no triggers')
        }
        expect(Object.keys(triggers)).toContain('push')
        // No filter: a push to any branch starts the checks.
        expect(triggers['push']).toBeNull()
    })

    test.each([
        ['the type check', 'bun run tsc'],
        ['the lint', 'bun run lint'],
        ['the tests', 'bun run test'],
        ['the format check', 'bun run format:check'],
        ['the Astro check', 'bun run check'],
        ['the build of the site', 'bun run build'],
        ['the format check of the Rust code', 'bun run rust:format:check'],
        ['the lint of the Rust code', 'bun run rust:lint'],
        ['the tests of the Rust code', 'bun run rust:test']
    ])('runs %s as a step of its own', async (_name, command) => {
        expect(await readCommands()).toContain(command)
    })

    test('runs the Rust checks on Linux and on Windows', async () => {
        const jobs = readJobs(await readWorkflow())
        const rust = jobs.find((job) =>
            readSteps(job).some((step) => step['run'] === 'bun run rust:test')
        )
        const strategy = rust?.['strategy']
        const matrix = isRecord(strategy) ? strategy['matrix'] : undefined
        const systems = isRecord(matrix) ? matrix['os'] : undefined
        expect(systems).toEqual(['ubuntu-latest', 'windows-latest'])
        // The job must run on the system of the matrix, not on a fixed one.
        expect(rust?.['runs-on']).toBe('${{ matrix.os }}')
    })

    // The parity test is one of the tests: it builds the Rust program and
    // compares its output with the TypeScript implementation (issue 29).
    test('gives the Rust toolchain to the job that runs the tests', async () => {
        const jobs = readJobs(await readWorkflow())
        const tests = jobs.find((job) =>
            readSteps(job).some((step) => step['run'] === 'bun run test')
        )
        const steps = tests === undefined ? [] : readSteps(tests)
        const toolchain = steps.findIndex(
            (step) =>
                typeof step['uses'] === 'string' &&
                step['uses'].startsWith('dtolnay/rust-toolchain@')
        )
        expect(toolchain).toBeGreaterThanOrEqual(0)
        expect(toolchain).toBeLessThan(steps.findIndex((step) => step['run'] === 'bun run test'))
    })

    // The browser tests (issue 57) drive the installed Chrome: the job of the
    // tests runs on the full Ubuntu image, and names the version of Chrome first.
    test('runs the tests on a system with Chrome, and shows its version first', async () => {
        const jobs = readJobs(await readWorkflow())
        const tests = jobs.find((job) =>
            readSteps(job).some((step) => step['run'] === 'bun run test')
        )
        expect(tests?.['runs-on']).toBe('ubuntu-latest')
        const steps = tests === undefined ? [] : readSteps(tests)
        const chrome = steps.findIndex((step) => step['run'] === 'google-chrome --version')
        expect(chrome).toBeGreaterThanOrEqual(0)
        expect(chrome).toBeLessThan(steps.findIndex((step) => step['run'] === 'bun run test'))
    })

    // The time budgets of the note page (issue 47, R57): Lighthouse needs
    // Chrome, which the full Ubuntu image of GitHub has.
    test('runs the time budgets of the note page in a job of its own, on a system with Chrome', async () => {
        const jobs = readJobs(await readWorkflow())
        const budgets = jobs.filter((job) =>
            readSteps(job).some((step) => step['run'] === 'bun run budgets')
        )
        expect(budgets).toHaveLength(1)
        expect(budgets[0]?.['runs-on']).toBe('ubuntu-latest')
        expect(readSteps(budgets[0] ?? {}).some((step) => step['run'] === 'bun run test')).toBe(
            false
        )
    })

    // The budget of the first search (issue 51, R57): the invented corpus of
    // full size is written first, in the job of the budgets.
    test('runs the budget of the first search on the invented corpus, in the job of the budgets', async () => {
        const jobs = readJobs(await readWorkflow())
        const budgets = jobs.find((job) =>
            readSteps(job).some((step) => step['run'] === 'bun run budgets')
        )
        const steps = readSteps(budgets ?? {})
        const runs = steps.map((step) => step['run'])
        const corpus = runs.indexOf('bun run corpus')
        const search = runs.indexOf('bun run budgets:search')
        expect(corpus).toBeGreaterThanOrEqual(0)
        expect(search).toBeGreaterThan(corpus)
        // It runs also when a time budget of the note page failed.
        expect(steps[corpus]?.['if']).toBe('${{ !cancelled() }}')
        expect(steps[search]?.['if']).toBe('${{ !cancelled() }}')
    })

    // The budgets of the publishing tool (issue 59, R97, PERF-15): on the
    // same corpus, with the Rust toolchain for the release build, in the job
    // of the budgets and not in the job of the tests.
    test('runs the tool budgets on the corpus, in the job of the budgets', async () => {
        const jobs = readJobs(await readWorkflow())
        const tool = jobs.filter((job) =>
            readSteps(job).some((step) => step['run'] === 'bun run budgets:tool')
        )
        expect(tool).toHaveLength(1)
        const steps = readSteps(tool[0] ?? {})
        const runs = steps.map((step) => step['run'])
        expect(runs).toContain('bun run budgets')
        expect(runs).not.toContain('bun run test')
        const budget = runs.indexOf('bun run budgets:tool')
        expect(budget).toBeGreaterThan(runs.indexOf('bun run corpus'))
        // The job runs by hand and weekly only (issue 208): no condition of
        // its own on main any more.
        expect(steps[budget]?.['if']).toBe('${{ !cancelled() }}')
        const rust = steps.findIndex((step) => step['name'] === 'Setup Rust')
        expect(rust).toBeGreaterThanOrEqual(0)
        expect(rust).toBeLessThan(budget)
        expect(steps[rust]?.['if']).toBeUndefined()
    })

    // The budgets run by hand and once a week, not on each push (issue 208,
    // decision of the author of 2026-12-07). The byte budgets stay tests of
    // the job `checks`.
    describe('the budgets job, by hand and weekly', () => {
        const BY_HAND_OR_WEEKLY =
            "${{ github.event_name == 'workflow_dispatch' || github.event_name == 'schedule' }}"

        async function budgetsJob(): Promise<Record<string, unknown>> {
            const workflow = await readWorkflow()
            const jobs = workflow['jobs']
            if (!isRecord(jobs) || !isRecord(jobs['budgets'])) {
                throw new Error('ci.yml has no job budgets')
            }
            return jobs['budgets']
        }

        test('the workflow has a weekly schedule, on Monday night (UTC), and runs by hand', async () => {
            const triggers = (await readWorkflow())['on']
            if (!isRecord(triggers)) {
                throw new Error('ci.yml has no triggers')
            }
            expect(Object.keys(triggers)).toContain('workflow_dispatch')
            const schedule = triggers['schedule']
            expect(Array.isArray(schedule)).toBe(true)
            const crons = (Array.isArray(schedule) ? schedule : [])
                .filter(isRecord)
                .map((entry) => entry['cron'])
            expect(crons).toHaveLength(1)
            // minute hour day-of-month month day-of-week: Monday, before 06:00.
            const [minute, hour, day, month, weekday] = String(crons[0]).split(' ')
            expect(minute).toMatch(/^\d+$/)
            expect(Number(hour)).toBeLessThan(6)
            expect([day, month, weekday]).toEqual(['*', '*', '1'])
        })

        test('runs only by hand or on the schedule, never on a push', async () => {
            expect((await budgetsJob())['if']).toBe(BY_HAND_OR_WEEKLY)
        })

        test('the other jobs, the gate before a merge, do not run on the schedule', async () => {
            const workflow = await readWorkflow()
            const jobs = workflow['jobs']
            if (!isRecord(jobs)) {
                throw new Error('ci.yml has no jobs')
            }
            const others = Object.entries(jobs).filter(([name]) => name !== 'budgets')
            expect(others.map(([name]) => name).sort()).toEqual(['checks', 'rust', 'ui'])
            for (const [, job] of others) {
                expect(isRecord(job) ? job['if'] : undefined).toBe(
                    "${{ github.event_name != 'schedule' }}"
                )
            }
        })

        test('a failed weekly run opens an issue, so that a slow drift is seen', async () => {
            const job = await budgetsJob()
            expect(job['permissions']).toEqual({ contents: 'read', issues: 'write' })
            const steps = readSteps(job)
            const last = steps.at(-1) ?? {}
            expect(last['if']).toBe("${{ failure() && github.event_name == 'schedule' }}")
            expect(String(last['run'])).toContain('gh issue create')
            // One open issue at a time: a second failure comments on it.
            expect(String(last['run'])).toContain('gh issue comment')
            expect(last['env']).toEqual({
                GH_TOKEN: '${{ github.token }}',
                RUN_URL:
                    '${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}'
            })
        })
    })

    // The UI tests (issue 92): a job of their own, in the one pinned image that
    // draws the reference images, which keeps the images of a failure. The job
    // runs in four parts at the same time (R160), each with a quarter of the
    // tests and artifacts of its own name.
    test('runs the UI tests in a job of their own, in four parts, in the pinned container image', async () => {
        const jobs = readJobs(await readWorkflow())
        const ui = jobs.filter((job) => readSteps(job).some((step) => step['run'] === UI_TESTS))
        expect(ui).toHaveLength(1)
        expect(jobs.flatMap(readSteps).filter((step) => step['run'] === 'bun run ui')).toHaveLength(
            0
        )
        const job = ui[0] ?? {}
        // A part that fails does not stop the others: each keeps its own images.
        expect(job['strategy']).toEqual({
            'fail-fast': false,
            'matrix': { part: ['1', '2', '3', '4'] }
        })
        const container = job['container']
        expect(isRecord(container) ? container['image'] : undefined).toBe(UI_CONTAINER_IMAGE)
        expect(UI_CONTAINER_IMAGE).toMatch(/@sha256:[0-9a-f]{64}$/u)
        const env = job['env']
        expect(isRecord(env) ? env['UI_CONTAINER'] : undefined).toBe(UI_CONTAINER_IMAGE)
        const steps = readSteps(job)
        expect(steps.some((step) => step['run'] === 'bun run test')).toBe(false)
        const uploads = steps.filter(
            (step) =>
                typeof step['uses'] === 'string' &&
                step['uses'].startsWith('actions/upload-artifact@')
        )
        const names = uploads.map((step) => {
            const options = step['with']
            return isRecord(options) ? options['name'] : undefined
        })
        // Two jobs of one run cannot keep two artifacts of one name.
        expect(names).toEqual([
            'ui-results-${{ matrix.part }}',
            'ui-reference-images-${{ matrix.part }}'
        ])
        expect(uploads.every((step) => step['if'] !== undefined)).toBe(true)
        // The new images get smaller before the job keeps them (issue 139).
        const update = steps.findIndex(
            (step) => typeof step['run'] === 'string' && step['run'].includes('--update-snapshots')
        )
        const smaller = steps.findIndex((step) => step['run'] === 'bun run ui:images')
        const kept = steps.findIndex(
            (step) =>
                isRecord(step['with']) &&
                step['with']['name'] === 'ui-reference-images-${{ matrix.part }}'
        )
        expect(update).toBeGreaterThanOrEqual(0)
        // The run of the failed tests reads the last run of its own part: no shard.
        expect(steps[update]?.['run']).toBe(
            'bun run ui --last-failed --update-snapshots=changed --reporter=list'
        )
        expect(smaller).toBeGreaterThan(update)
        expect(kept).toBeGreaterThan(smaller)
        expect(steps[smaller]?.['if']).toBe(steps[kept]?.['if'])
    })

    test('pins the Playwright image of the version of @playwright/test', async () => {
        const manifest: unknown = await Bun.file(
            fileURLToPath(new URL('../package.json', import.meta.url))
        ).json()
        const development = isRecord(manifest) ? manifest['devDependencies'] : undefined
        const version = isRecord(development) ? development['@playwright/test'] : undefined
        expect(typeof version).toBe('string')
        expect(UI_CONTAINER_IMAGE).toStartWith(
            `mcr.microsoft.com/playwright:v${String(version)}-noble@`
        )
        expect(isRecord(development) ? development['playwright-core'] : undefined).toBe(version)
    })

    test('lets no job and no step fail without failing the run', async () => {
        const jobs = readJobs(await readWorkflow())
        const tolerant = [...jobs, ...jobs.flatMap(readSteps)].filter(
            (entry) => 'continue-on-error' in entry
        )
        expect(tolerant).toEqual([])
    })
})
