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

/** True for an address that a link card keeps (rule 6 of "The cleaned canvas"), written again here. */
function keptAddress(url: string): boolean {
    const match = /^https?:\/\/([^/?#]*)/u.exec(url)
    return (
        match !== null &&
        url.length > (url.startsWith('https') ? 8 : 7) &&
        !(match[1] ?? '').includes('@') &&
        !Array.from(url).some((one) => {
            const code = one.codePointAt(0) ?? 0
            return code <= 0x20 || (code >= 0x7f && code <= 0x9f)
        })
    )
}

/**
 * What the stored canvases of one step hold that they must not (issue 161):
 * a card of a note or a canvas that the manifest of the step does not have as
 * published, a card of another file that the entry of the canvas does not
 * list as an attachment or that is in a folder of the deny list, an image
 * behind a group, and an address that a link card withholds. And the bytes of
 * the whole store hold no file and no address that the plan of the step
 * withheld, but as the text of the author in a text card, or as a link of a
 * text card to a note, which the rules of a note keep.
 */
function storedLeaks(store: Record<string, string>, withheld: unknown): string[] {
    const published = new Set<string>()
    const attachments = new Map<string, Set<string>>()
    for (const [file, text] of Object.entries(store)) {
        if (file.startsWith('manifest/')) {
            const entry = JSON.parse(text) as {
                path?: string
                state?: string
                attachments?: { link: string; path: string }[]
            }
            if (entry.state === 'published' && entry.path !== undefined) {
                published.add(entry.path)
                attachments.set(
                    entry.path,
                    new Set((entry.attachments ?? []).map((item) => item.link))
                )
            }
        }
    }
    const configuration = JSON.parse(store['configuration.json'] ?? '{}') as {
        denyList?: string[]
    }
    const denied = (path: string): boolean =>
        (configuration.denyList ?? []).some((folder) => path.startsWith(`${folder}/`))
    const leaks: string[] = []
    for (const [file, text] of Object.entries(store)) {
        if (!file.startsWith('canvases/')) {
            continue
        }
        const path = file.slice('canvases/'.length)
        const canvas = JSON.parse(text) as {
            nodes?: { type?: string; file?: string; url?: string; background?: string }[]
        }
        for (const node of canvas.nodes ?? []) {
            const target = node.file
            // Issue 179: an image behind a group stays only as an attachment of
            // the canvas, out of the folders of the deny list.
            if (
                node.background !== undefined &&
                (!(attachments.get(path)?.has(node.background) ?? false) || denied(node.background))
            ) {
                leaks.push(`${file}: the image behind a group ${node.background}`)
            }
            if (node.type === 'link' && !keptAddress(node.url ?? '')) {
                leaks.push(`${file}: the address ${node.url ?? ''}`)
            }
            if (node.type !== 'file' || target === undefined) {
                continue
            }
            const note = target.endsWith('.md') || target.endsWith('.canvas')
            if (
                (note && !published.has(target)) ||
                (!note && (!(attachments.get(path)?.has(target) ?? false) || denied(target)))
            ) {
                leaks.push(`${file}: ${target}`)
            }
        }
    }
    const items = Array.isArray(withheld)
        ? (withheld as { files?: string[]; addresses?: string[] }[])
        : []
    for (const item of items) {
        for (const address of item.addresses ?? []) {
            for (const [file, text] of Object.entries(store)) {
                if (address !== '' && text.includes(JSON.stringify(address).slice(1, -1))) {
                    leaks.push(`${file}: the withheld address ${address}`)
                }
            }
        }
        for (const target of item.files ?? []) {
            const card = `"file": ${JSON.stringify(target)}`
            for (const [file, text] of Object.entries(store)) {
                if (file.startsWith('canvases/') && text.includes(card)) {
                    leaks.push(`${file}: the withheld file ${target}`)
                }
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

    test('no stored canvas names a note, a file or an address that is withheld, at any step', () => {
        const leaks: string[] = []
        let canvases = 0
        for (const run of runs) {
            for (const [step, result] of run.typescript.entries()) {
                const store = result.files.store
                canvases += Object.keys(store).filter((file) => file.startsWith('canvases/')).length
                // The withheld cards of a plan that the step applied, and that
                // committed: a plan alone changes no stored canvas.
                const applied =
                    result.plan !== undefined &&
                    'value' in result.plan &&
                    result.outcome !== undefined &&
                    'value' in result.outcome &&
                    result.outcome.failure !== true
                const planned = applied
                    ? (result.plan as { value: { withheldCards?: unknown } }).value.withheldCards
                    : undefined
                leaks.push(
                    ...storedLeaks(store, planned).map(
                        (leak) =>
                            `seed ${String(run.given.seed)}, step ${String(step + 1)}: ${leak}`
                    )
                )
            }
        }
        expect(leaks).toEqual([])
        expect(canvases).toBeGreaterThan(0)
    })

    test('no byte of a canvas on the ignored paths is in the store, on both runs, after the list (issue 162)', () => {
        const leaks: string[] = []
        let lists = 0
        let refusedForms = 0
        for (const run of runs) {
            const steps = run.given.steps
            for (const [index, step] of steps.entries()) {
                const named = /; ignored: (\[[^\]]*\])/u.exec(step.why)
                if (named === null) {
                    continue
                }
                const canvases = JSON.parse(named[1] ?? '[]') as string[]
                lists += canvases.length > 0 ? 1 : 0
                if (step.why.includes('; refused: ')) {
                    refusedForms += 1
                    // The next step publishes those canvases: both sides refuse it.
                    for (const side of [run.typescript, run.rust]) {
                        const next = side[index + 1]
                        const refused = [next?.plan, next?.outcome].some(
                            (outcome) => outcome !== undefined && 'refused' in outcome
                        )
                        if (!refused) {
                            leaks.push(
                                `seed ${String(run.given.seed)}, step ${String(index + 2)}: not refused`
                            )
                        }
                    }
                }
                // Until another device writes the configuration again: no
                // path of a canvas of the list, and no text of its cards, in
                // any file of the store, also as a card of another canvas or
                // in a manifest entry. The configuration and the log of the
                // edits name the path of the guard itself.
                for (let later = index; later < steps.length; later++) {
                    const after = steps[later]
                    if (
                        later > index &&
                        after?.do === 'store' &&
                        'configuration.json' in after.files
                    ) {
                        break
                    }
                    for (const [side, results] of [
                        ['typescript', run.typescript],
                        ['rust', run.rust]
                    ] as const) {
                        const files = results[later]?.files
                        if (files === undefined) {
                            continue
                        }
                        for (const canvas of canvases) {
                            const cards = (files.vault[canvas] ?? '').match(/Card \d+\./gu) ?? []
                            for (const [name, text] of Object.entries(files.store)) {
                                if (name === 'configuration.json' || name === 'edits.json') {
                                    continue
                                }
                                for (const secret of [canvas, ...cards]) {
                                    if (name.includes(secret) || text.includes(secret)) {
                                        leaks.push(
                                            `seed ${String(run.given.seed)}, step ${String(later + 1)}, ${side}: ${name} holds ${secret}`
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        expect(leaks).toEqual([])
        expect(lists).toBeGreaterThan(0)
        expect(refusedForms).toBeGreaterThan(0)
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
        expect(count(/"addresses":\["/u)).toBeGreaterThan(0)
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
