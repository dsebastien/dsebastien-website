import { appendFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { changedFiles, dependencyGraph, isSpec, workingTree } from './affected-specs.ts'
import type { Graph, Repository } from './affected-specs.ts'

// The rule of the paths of CI (issue 249): which jobs a branch can affect. A
// push to main, a tag and a run by hand run every job; a branch runs the job
// `checks` always, and the jobs `rust` and `ui` only when one of its changes
// (`git diff origin/main...HEAD`) can affect them. Where the rule cannot tell,
// the job runs. A job that the rule skips still runs its first steps, and
// passes: the gate before a merge stays the green run of the branch.
//
//     bun scripts/ci-jobs.ts <rust|ui> [<base>]
//
// It prints the reason, and writes `run=true` or `run=false` to the file of
// GITHUB_OUTPUT when CI gives one.

/** A job that the rule can skip. */
export type Job = 'rust' | 'ui'

export const JOBS: readonly Job[] = ['rust', 'ui']

/** Whether a job runs, and why. */
export interface Decision {
    readonly run: boolean
    readonly why: string
}

/** A configuration file of the root or of a workspace: `eslint.config.ts`, `astro.config.ts`. */
const CONFIGURATION = /^(?:(?:apps|packages)\/[^/]+\/)?[^/]+\.config\.[^/]+$/u

/**
 * The files whose change runs every job: the shared fixtures, the parity
 * tests, the workflow and this rule, the install, the tool chains, and the
 * configuration of the tests, of TypeScript and of the tools.
 */
function runsEveryJob(path: string): string | undefined {
    const name = path.slice(path.lastIndexOf('/') + 1)
    if (name === 'bunfig.toml') return `${path}: the configuration of the tests`
    if (/^tsconfig.*\.json$/u.test(name)) return `${path}: the configuration of TypeScript`
    if (CONFIGURATION.test(path)) return `${path}: the configuration of a tool`
    if (path.startsWith('fixtures/')) return 'a file of the shared fixtures'
    if (path.startsWith('parity/')) return 'a file of the parity tests'
    if (path.startsWith('.github/')) return 'the workflow'
    if (path === 'scripts/ci-jobs.ts' || path === 'scripts/affected-specs.ts') {
        return 'the rule of the paths'
    }
    if (name === 'bun.lock' || name === 'Cargo.lock') return `${name}: a lockfile`
    if (name === 'package.json') return `${path}: the install and the scripts`
    if (path === 'rust-toolchain.toml' || path === '.nvmrc') return `${path}: a tool chain`
    if (path.startsWith('packages/testing/') && !isSpec(path)) {
        return 'a test helper of packages/testing'
    }
    return undefined
}

/** The Rust program, its tool chain and what its tests read. */
function readByRust(repository: Repository): (path: string) => boolean {
    // The files that the Rust code puts into the program or its tests.
    const included = new Set<string>()
    for (const file of repository.files.filter((one) => one.endsWith('.rs'))) {
        const folder = file.slice(0, file.lastIndexOf('/'))
        for (const match of repository
            .text(file)
            .matchAll(/include_(?:str|bytes)!\(\s*"([^"]+)"\s*\)/gu)) {
            const parts = folder.split('/')
            for (const part of (match[1] ?? '').split('/')) {
                if (part === '..') parts.pop()
                else if (part !== '.' && part !== '') parts.push(part)
            }
            included.add(parts.join('/'))
        }
    }
    return (path) =>
        path.startsWith('cli/') ||
        path.endsWith('.rs') ||
        path === 'Cargo.toml' ||
        included.has(path)
}

/** The scripts of the job `ui` outside the site: `bun run ui` and `bun run ui:images`. */
const UI_SCRIPTS = new Set(['scripts/ui-tests.ts', 'scripts/ui-images.ts'])

/** A file of the site that the job `ui` builds or runs: every file but a spec. */
function inSite(path: string): boolean {
    return path.startsWith('apps/site/') && !isSpec(path)
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The folders of the workspaces that the site depends on (`workspace:` in
 * its `package.json`), and the ones that those depend on: the build of the
 * site bundles them, also the files that no import of the graph names.
 */
function siteWorkspaces(repository: Repository): string[] {
    const folders = new Map<string, string>()
    const needs = new Map<string, string[]>()
    for (const file of repository.files) {
        if (!/^(?:apps|packages)\/[^/]+\/package\.json$/u.test(file)) continue
        let manifest: unknown
        try {
            manifest = JSON.parse(repository.text(file))
        } catch {
            continue
        }
        if (!isRecord(manifest) || typeof manifest['name'] !== 'string') continue
        const folder = file.slice(0, -'/package.json'.length)
        folders.set(manifest['name'], folder)
        const own: string[] = []
        for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
            const list = manifest[field]
            if (!isRecord(list)) continue
            for (const [dependency, version] of Object.entries(list)) {
                if (typeof version === 'string' && version.startsWith('workspace:')) {
                    own.push(dependency)
                }
            }
        }
        needs.set(folder, own)
    }
    const found = new Set<string>()
    const visit = (folder: string): void => {
        for (const dependency of needs.get(folder) ?? []) {
            const next = folders.get(dependency)
            if (next === undefined || found.has(next)) continue
            found.add(next)
            visit(next)
        }
    }
    visit('apps/site')
    found.delete('apps/site')
    return [...found]
}

/**
 * True when a file reaches the site or a script of the UI tests through the
 * imports or a path in a string. The site is built in its own folder, so the
 * edges of a build (`bun run build` of a workspace) do not count.
 */
function reachesUi(graph: Graph, file: string): boolean {
    const seen = new Set<string>([file])
    let queue = [file]
    while (queue.length > 0) {
        const next: string[] = []
        for (const one of queue) {
            if (inSite(one) || UI_SCRIPTS.has(one)) return true
            for (const dependent of graph.dependents(one)) {
                if (dependent.kind === 'build' || seen.has(dependent.file)) continue
                seen.add(dependent.file)
                next.push(dependent.file)
            }
        }
        queue = next
    }
    return false
}

/** The jobs that a set of changed files can affect, with the reason of each. */
export function decideJobs(
    repository: Repository,
    changed: readonly string[]
): Record<Job, Decision> {
    const files = [...new Set(changed)].sort()
    for (const file of files) {
        const why = runsEveryJob(file)
        if (why !== undefined) {
            const decision = { run: true, why: `${file}: ${why}` }
            return { rust: decision, ui: decision }
        }
    }
    const rust = readByRust(repository)
    const rustFile = files.find(rust)
    const packages = siteWorkspaces(repository)
    let graph: Graph | undefined
    const uiFile = files.find((file) => {
        if (inSite(file) || UI_SCRIPTS.has(file)) return true
        if (!isSpec(file) && packages.some((folder) => file.startsWith(`${folder}/`))) return true
        graph ??= dependencyGraph(repository)
        return reachesUi(graph, file)
    })
    return {
        rust:
            rustFile === undefined
                ? { run: false, why: 'no change of the Rust program or of a file it reads' }
                : { run: true, why: `${rustFile}: the Rust program or a file it reads` },
        ui:
            uiFile === undefined
                ? { run: false, why: 'no change reaches the site or the UI tests' }
                : {
                      run: true,
                      why: `${uiFile}: reaches the site, a package that it builds, or the UI tests`
                  }
    }
}

/** True when CI runs every job: a push to main, a tag, a run by hand. */
export function runsEverything(environment: Readonly<Record<string, string | undefined>>): boolean {
    const ref = environment['GITHUB_REF'] ?? ''
    const event = environment['GITHUB_EVENT_NAME'] ?? ''
    return event !== 'push' || ref === 'refs/heads/main' || ref.startsWith('refs/tags/')
}

function decide(job: Job, root: string, base: string): Decision {
    if (process.env['GITHUB_ACTIONS'] === 'true' && runsEverything(process.env)) {
        return { run: true, why: 'main, a tag or a run by hand: every job runs' }
    }
    try {
        return decideJobs(workingTree(root), changedFiles(root, base))[job]
    } catch (error) {
        return { run: true, why: `the changes cannot be read (${String(error)})` }
    }
}

if (import.meta.main) {
    const [name = '', base = 'origin/main', ...rest] = process.argv.slice(2)
    const job = JOBS.find((one) => one === name)
    if (job === undefined || rest.length > 0) {
        process.stderr.write('Usage: bun scripts/ci-jobs.ts <rust|ui> [<base>]\n')
        process.exit(2)
    }
    const decision = decide(job, fileURLToPath(new URL('..', import.meta.url)), base)
    process.stdout.write(`ci-jobs: ${job} ${decision.run ? 'runs' : 'skips'}: ${decision.why}\n`)
    const output = process.env['GITHUB_OUTPUT']
    if (output !== undefined && output !== '') {
        appendFileSync(output, `run=${String(decision.run)}\n`)
    }
}
