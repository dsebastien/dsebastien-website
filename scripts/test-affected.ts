import { fileURLToPath } from 'node:url'
import { changedFiles, describeSelection, selectSpecs, workingTree } from './affected-specs.ts'
import { splitArguments } from './test.ts'

// Runs only the spec files that a change can affect (`scripts/affected-specs.ts`
// chooses them), with the runner of `bun run test` (`scripts/test.ts`).
//
//     bun run test:affected [<base>] [--list] [--jobs N]
//
// The change is the commits since the base (default: origin/main) and the
// changes that are not committed yet. `--list` prints the chosen specs and
// the reason for each, and runs nothing. `--jobs N` goes to the runner. CI
// runs every spec.

const ROOT = fileURLToPath(new URL('..', import.meta.url))

const USAGE = 'Usage: bun run test:affected [<base>] [--list] [--jobs N]\n'
const args = process.argv.slice(2)
const list = args.includes('--list')
let split: ReturnType<typeof splitArguments>
try {
    split = splitArguments(args.filter((arg) => arg !== '--list'))
} catch {
    process.stderr.write(USAGE)
    process.exit(2)
}
const positional = split.patterns
if (split.options.some((option) => option.name !== '--jobs') || positional.length > 1) {
    process.stderr.write(USAGE)
    process.exit(2)
}
const jobs = split.options.flatMap((option) => option.args)
const base = positional[0] ?? 'origin/main'

const started = performance.now()
const selection = selectSpecs(workingTree(ROOT), changedFiles(ROOT, base))
const chosen = `${String(selection.specs.size)} spec files${selection.everything ? ' (the whole suite)' : ''}`

if (list) {
    process.stdout.write(describeSelection(selection))
    process.stdout.write(
        `Chosen in ${String(Math.round(performance.now() - started))} ms, against ${base}.\n`
    )
    process.exit(0)
}
if (selection.specs.size === 0) {
    process.stdout.write(`test:affected: no spec can be affected by the changes against ${base}.\n`)
    process.exit(0)
}

process.stdout.write(`test:affected: ${chosen}, against ${base}.\n`)
const paths = selection.everything ? [] : [...selection.specs.keys()].map((spec) => `./${spec}`)
const child = Bun.spawn([process.execPath, 'scripts/test.ts', ...jobs, ...paths], {
    cwd: ROOT,
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit'
})
const code = await child.exited
const seconds = Math.round((performance.now() - started) / 1000)
process.stdout.write(
    `test:affected: ${chosen} in ${String(seconds)} s, exit code ${String(code)}.\n`
)
process.exit(code)
