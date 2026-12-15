import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { imagesOfCommit, megabytes, mergedParts, smallerImages, UI_IMAGES } from './ui-images.ts'

// Accepts the reference images of the UI tests (issue 92) that CI made in the
// pinned container image, on a machine with no Docker. The job `ui` runs in
// four parts (R160). When a screenshot of a part differs or has no reference
// image, the part draws the new images of its failed tests and keeps the
// whole folder as the artifact `ui-reference-images-<part>`; a run made
// before R160 kept one artifact, `ui-reference-images`. This command
// downloads the artifacts of the run of the commit that is checked out, once
// every part of its job `ui` is done (or of `--run <id>`), makes them smaller
// merges the new images of the parts against the images of the commit that the
// run tested (`mergedParts()`), makes them smaller with no change of their
// pixels (`ui-images.ts`, issue 139) and puts the result in
// `apps/site/ui/__screenshots__`. Review the images with `git diff`, then
// commit them.
//
//     bun run ui:accept [--run <id> [--force]]

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const IMAGES = UI_IMAGES
/** The artifact of a part of the job `ui`, or the one artifact of a run made before R160. */
const ARTIFACT = /^ui-reference-images(?:-[1-4])?$/u

const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: { run: { type: 'string' }, force: { type: 'boolean', default: false } },
    strict: true
})

/** The standard output of a command; it throws when the command fails. */
async function output(command: string[]): Promise<string> {
    const child = Bun.spawn(command, { cwd: ROOT, stdout: 'pipe', stderr: 'inherit' })
    const text = await new Response(child.stdout).text()
    if ((await child.exited) !== 0) throw new Error(`${command.join(' ')} failed`)
    return text.trim()
}

/** A run of CI and the commit that it tested. */
interface Run {
    id: string
    sha: string
}

/**
 * Refuses a run whose job `ui` is not done: every part, `ui (1)` to `ui (4)`
 * (`ui` in a run made before R160). The other jobs may still run.
 */
async function checkPartsDone(id: string): Promise<void> {
    const statuses = await output([
        'gh',
        'run',
        'view',
        id,
        '--json',
        'jobs',
        '--jq',
        '.jobs[] | select(.name == "ui" or (.name | startswith("ui ("))) | .status'
    ])
    const waiting = statuses.split('\n').filter((status) => status !== 'completed')
    if (statuses === '' || waiting.length > 0) {
        throw new Error(
            `the job "ui" of run ${id} is not done yet (${waiting.join(', ') || 'not started'})`
        )
    }
}

async function runOfHead(): Promise<Run> {
    const branch = await output(['git', 'rev-parse', '--abbrev-ref', 'HEAD'])
    const head = await output(['git', 'rev-parse', 'HEAD'])
    const list: unknown = JSON.parse(
        await output([
            'gh',
            'run',
            'list',
            '--workflow',
            'ci.yml',
            '--branch',
            branch,
            '--limit',
            '20',
            '--json',
            'databaseId,headSha'
        ])
    )
    const runs = Array.isArray(list) ? list : []
    const run: unknown = runs.find(
        (item: unknown) =>
            typeof item === 'object' && item !== null && Reflect.get(item, 'headSha') === head
    )
    const id: unknown =
        typeof run === 'object' && run !== null ? Reflect.get(run, 'databaseId') : undefined
    if (typeof id !== 'number') {
        throw new Error(`no run of CI for ${head.slice(0, 7)} on ${branch}: push the commit first`)
    }
    await checkPartsDone(String(id))
    return { id: String(id), sha: head }
}

/** Refuses a run of another commit than the one checked out, unless `--force`. */
async function runOfOption(run: string): Promise<Run> {
    const sha = await output(['gh', 'run', 'view', run, '--json', 'headSha', '--jq', '.headSha'])
    const head = await output(['git', 'rev-parse', 'HEAD'])
    if (sha !== head && !values.force) {
        throw new Error(
            `run ${run} tested ${sha.slice(0, 7)}, not the commit checked out (${head.slice(0, 7)}): add --force to take its images anyway`
        )
    }
    await checkPartsDone(run)
    return { id: run, sha }
}

/** The names of the artifacts of reference images that a run still keeps, in the order of the parts. */
async function artifactsOf(run: string): Promise<string[]> {
    const names = await output([
        'gh',
        'api',
        '--paginate',
        `repos/{owner}/{repo}/actions/runs/${run}/artifacts`,
        '--jq',
        '.artifacts[] | select(.expired | not) | .name'
    ])
    const kept = names
        .split('\n')
        .filter((name) => ARTIFACT.test(name))
        .sort()
    if (kept.length === 0) {
        throw new Error(
            `run ${run} kept no reference images: no part of its job "ui" failed, or they expired`
        )
    }
    return kept
}

const { id: run, sha } =
    values.run === undefined ? await runOfHead() : await runOfOption(values.run)
const artifacts = await artifactsOf(run)
const download = join(ROOT, '.cache', 'ui', 'accept')
const merged = join(ROOT, '.cache', 'ui', 'accept-merged')
await rm(download, { recursive: true, force: true })
await rm(merged, { recursive: true, force: true })
await mkdir(download, { recursive: true })
await mkdir(merged, { recursive: true })
// One folder per part: with one name, `gh run download` puts the files in the
// folder itself.
const parts = artifacts.map((name) => join(download, name))
for (const [index, name] of artifacts.entries()) {
    await output(['gh', 'run', 'download', run, '--name', name, '--dir', parts[index] ?? ''])
}
// The base of the merge is the images of the commit that the run tested, not
// the tree: the tree may already hold images that an earlier accept wrote.
const exists = Bun.spawnSync(['git', 'cat-file', '-e', `${sha}^{commit}`], {
    cwd: ROOT,
    stderr: 'ignore'
})
if (exists.exitCode !== 0) await output(['git', 'fetch', '--quiet', 'origin', sha])
const base = await mkdtemp(join(tmpdir(), 'ui-accept-'))
const { count } = await imagesOfCommit(ROOT, sha, base)
    .then(async () => await mergedParts(parts, base, merged))
    .finally(async () => {
        await rm(base, { recursive: true, force: true })
    })
// Smaller before they enter the tree: a failure leaves the images of the tree as
// they were. The job `ui` makes them smaller too; an artifact of an older run
// may not be.
const { after } = await smallerImages(merged)
await rm(IMAGES, { recursive: true, force: true })
await cp(merged, IMAGES, { recursive: true })
await rm(download, { recursive: true, force: true })
await rm(merged, { recursive: true, force: true })
console.error(
    `Accepted ${String(count)} reference images of run ${run} (${megabytes(after)}, from ${artifacts.join(', ')}). Review them with git status and git diff, then commit them.`
)
