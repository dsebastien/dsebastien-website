import { cp, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { megabytes, smallerImages, UI_IMAGES } from './ui-images.ts'

// Accepts the reference images of the UI tests (issue 92) that CI made in the
// pinned container image, on a machine with no Docker. When a screenshot of
// the job `ui` differs or has no reference image, the job draws the new
// images of the failed tests and keeps the whole folder as the artifact
// `ui-reference-images`. This command downloads that artifact of the run of
// the commit that is checked out, once its job `ui` is done (or of
// `--run <id>`), into
// `apps/site/ui/__screenshots__`, and makes them smaller with no change of
// their pixels (`ui-images.ts`, issue 139). Review the images with `git diff`, then
// commit them.
//
//     bun run ui:accept [--run <id> [--force]]

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const IMAGES = UI_IMAGES
const ARTIFACT = 'ui-reference-images'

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

async function runOfHead(): Promise<string> {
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
    // The other jobs may still run: only the job `ui` must be done.
    const status = await output([
        'gh',
        'run',
        'view',
        String(id),
        '--json',
        'jobs',
        '--jq',
        '.jobs[] | select(.name == "ui") | .status'
    ])
    if (status !== 'completed') {
        throw new Error(
            `the job "ui" of run ${String(id)} is not done yet (${status || 'not started'})`
        )
    }
    return String(id)
}

/** Refuses a run of another commit than the one checked out, unless `--force`. */
async function runOfOption(run: string): Promise<string> {
    const sha = await output(['gh', 'run', 'view', run, '--json', 'headSha', '--jq', '.headSha'])
    const head = await output(['git', 'rev-parse', 'HEAD'])
    if (sha !== head && !values.force) {
        throw new Error(
            `run ${run} tested ${sha.slice(0, 7)}, not the commit checked out (${head.slice(0, 7)}): add --force to take its images anyway`
        )
    }
    return run
}

const run = values.run === undefined ? await runOfHead() : await runOfOption(values.run)
const download = join(ROOT, '.cache', 'ui', 'accept')
await rm(download, { recursive: true, force: true })
await mkdir(download, { recursive: true })
await output(['gh', 'run', 'download', run, '--name', ARTIFACT, '--dir', download])
// Smaller before they enter the tree: a failure leaves the images of the tree as
// they were. The job `ui` makes them smaller too; an artifact of an older run
// may not be.
const { count, after } = await smallerImages(download)
await rm(IMAGES, { recursive: true, force: true })
await cp(download, IMAGES, { recursive: true })
await rm(download, { recursive: true, force: true })
console.error(
    `Accepted ${String(count)} reference images of run ${run} (${megabytes(after)}). Review them with git status and git diff, then commit them.`
)
