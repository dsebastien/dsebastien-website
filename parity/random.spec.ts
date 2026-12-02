import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { availableParallelism } from 'node:os'
import { caseOf } from './random/case.ts'
import { makeRunner, runSeeds, type CaseRun, type Runner } from './random/run.ts'
import { sharedScenario } from './random/shared.ts'
import { buildRustProgram } from './harness.ts'

// The short run of the random parity test (issue 112): the cases of fixed
// seeds, each on the TypeScript and on the Rust implementation, compared step
// by step (the queue, the plan, the lists of a report, an event, a refusal,
// and every file left in the vault, the content store, the attachment storage
// and the stored plans). A failure names its seed: `bun run parity:random
// --seed <seed> --count 1` runs it again, and `--print` gives it as a shared
// queue scenario. A failure here blocks a release.

/**
 * The seeds of the short run: 1 to 200 in CI (the variable `CI` is set), 1 to
 * 60 elsewhere. A case starts many git processes, which cost much more time on
 * Windows than on Linux, so a local run stays near a minute.
 */
const SEEDS = Array.from({ length: process.env['CI'] ? 200 : 60 }, (_, index) => index + 1)

/** The cases that run at the same time. Each one runs its own git processes. */
const PARALLEL = Math.min(16, Math.max(4, availableParallelism()))

let runner: Runner | undefined
let runs: CaseRun[] = []

beforeAll(async () => {
    runner = await makeRunner(await buildRustProgram())
    runs = await runSeeds(runner, SEEDS, PARALLEL)
}, 600_000)

afterAll(async () => {
    await runner?.[Symbol.asyncDispose]()
})

/** The texts of the results of the TypeScript runs, one per step, to count what the cases did. */
function results(): string[] {
    return runs.flatMap((run) =>
        run.typescript.map((result) => JSON.stringify([result.plan, result.outcome]))
    )
}

/**
 * The files of the cards of the stored canvases that name a note or a canvas
 * that the manifest of the same step does not have as published (issue 161):
 * after each step, a stored canvas holds no path of a note that is not
 * published, also after an unpublish, a takedown or a forced removal.
 */
function storedLeaks(store: Record<string, string>): string[] {
    const published = new Set<string>()
    for (const [file, text] of Object.entries(store)) {
        if (file.startsWith('manifest/')) {
            const entry = JSON.parse(text) as { path?: string; state?: string }
            if (entry.state === 'published' && entry.path !== undefined) {
                published.add(entry.path)
            }
        }
    }
    const leaks: string[] = []
    for (const [file, text] of Object.entries(store)) {
        if (!file.startsWith('canvases/')) {
            continue
        }
        const canvas = JSON.parse(text) as { nodes?: { type?: string; file?: string }[] }
        for (const node of canvas.nodes ?? []) {
            const target = node.file
            if (
                node.type === 'file' &&
                target !== undefined &&
                (target.endsWith('.md') || target.endsWith('.canvas')) &&
                !published.has(target)
            ) {
                leaks.push(`${file}: ${target}`)
            }
        }
    }
    return leaks
}

describe('the short run of the random parity test', () => {
    test('both implementations give the same result at each step of each case', () => {
        const failures = runs
            .filter((run) => run.difference !== undefined)
            .map((run) => {
                const step = run.difference?.step ?? 0
                const why = run.given.steps[step]?.why ?? ''
                return `seed ${String(run.given.seed)}, step ${String(step + 1)} (${why}): ${run.difference?.part ?? ''}`
            })
        expect(failures).toEqual([])
        expect(runs.length).toBe(SEEDS.length)
    })

    test('no stored canvas names a note or a canvas that is not published, at any step', () => {
        const leaks: string[] = []
        let canvases = 0
        for (const run of runs) {
            for (const [step, result] of run.typescript.entries()) {
                const store = result.files.store
                canvases += Object.keys(store).filter((file) => file.startsWith('canvases/')).length
                leaks.push(
                    ...storedLeaks(store).map(
                        (leak) =>
                            `seed ${String(run.given.seed)}, step ${String(step + 1)}: ${leak}`
                    )
                )
            }
        }
        expect(leaks).toEqual([])
        expect(canvases).toBeGreaterThan(0)
    })

    // The comparison must have something to compare: the cases reach the
    // guards, the renames, the takedowns and the moves, where the reviews of
    // issues 40 and 42 found their blockers.
    test('the cases reach the guards, the renames, the takedowns and the refusals', () => {
        const texts = results()
        const count = (pattern: RegExp) => texts.filter((text) => pattern.test(text)).length
        expect(count(/"forcedRemove":\["/u)).toBeGreaterThan(0)
        expect(count(/"move":\[\{/u)).toBeGreaterThan(0)
        expect(count(/"renamed":\[\{/u)).toBeGreaterThan(0)
        expect(count(/"takenDown":\["/u)).toBeGreaterThan(0)
        expect(count(/"removed":\["/u)).toBeGreaterThan(0)
        expect(count(/"attachmentsUploaded":\["/u)).toBeGreaterThan(0)
        expect(count(/"attachmentsRemoved":\[\{/u)).toBeGreaterThan(0)
        expect(count(/has the publish_ignore property/u)).toBeGreaterThan(0)
        expect(count(/is in a folder of the deny list/u)).toBeGreaterThan(0)
        // The canvases (issue 161): withheld cards and canvases that are held.
        expect(count(/"withheldCards":\[\{/u)).toBeGreaterThan(0)
        expect(count(/"heldCanvases":\["/u)).toBeGreaterThan(0)
        // Most steps succeed: a case of refusals only compares little.
        const refused = count(/"refused":/u)
        expect(refused).toBeLessThan(texts.length / 4)
    })
})

describe('the attachments that leave the site (issue 135)', () => {
    test('the report of a publication with no note left out lists those of its plan', () => {
        let compared = 0
        for (const result of runs.flatMap((run) => run.typescript)) {
            const { plan, outcome } = result
            if (
                plan !== undefined &&
                'value' in plan &&
                outcome !== undefined &&
                'value' in outcome
            ) {
                const report = outcome.value as { failed: unknown[]; attachmentsRemoved: unknown }
                if (report.failed.length === 0) {
                    const planned = plan.value as { attachmentsRemoved: unknown }
                    expect(report.attachmentsRemoved).toEqual(planned.attachmentsRemoved)
                    compared += 1
                }
            }
        }
        expect(compared).toBeGreaterThan(0)
    })
})

describe('the cases of the random parity test', () => {
    test('the same seed gives the same case again, and another seed another case', () => {
        expect(caseOf(41)).toEqual(caseOf(41))
        expect(caseOf(41)).not.toEqual(caseOf(42))
    })

    test('a case prints as a shared queue scenario that states each step', () => {
        const run = runs.find((each) => each.given.steps.some((step) => step.do === 'unpublish'))
        if (run === undefined) {
            throw new Error('no case of the short run has an unpublish')
        }
        const scenario = sharedScenario(run.given, run.typescript, run.rust)
        const steps = scenario['steps'] as Record<string, unknown>[]
        expect(scenario['name']).toBe(`random case of the seed ${String(run.given.seed)}`)
        expect(scenario['vault']).toEqual(run.given.vault)
        expect(steps.at(-1)?.['do']).toBe('expect')
        for (const step of steps) {
            if (
                ['status', 'publish', 'unpublish', 'takedown', 'edit'].includes(String(step['do']))
            ) {
                // Each run states what it gave: a refusal, or its result.
                const states = ['refused', 'queue', 'report', 'event'].filter((key) => key in step)
                expect(states.length).toBe(1)
            }
        }
        // The shared file is JSON: the scenario goes there as it is.
        expect(JSON.parse(JSON.stringify(scenario))).toEqual(scenario)
    })
})
