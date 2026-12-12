import { existsSync, readFileSync } from 'node:fs'
import { join as joinPath } from 'node:path'

// The choice of the spec files that a change can affect (`bun run test:affected`,
// `scripts/test-affected.ts`). It follows the import graph of the TypeScript of
// the whole workspace backwards, from each changed file to every spec file that
// imports it directly or through other files. Where the graph cannot see a
// dependency, it runs more: every spec of a workspace, or the whole suite. Each
// spec and each changed file gets the rule that chose it. CI still runs every
// spec: this choice only makes the runs on a machine short.

/** The files of a repository and their text. */
export interface Repository {
    /** Every file of the working tree, relative to its root, with forward slashes. */
    readonly files: readonly string[]
    /** The text of a file of `files`. */
    text(path: string): string
}

/** How a file depends on another one. */
export type EdgeKind = 'import' | 'path' | 'build'

/** A file that depends on another one, and how. */
export interface Dependent {
    readonly file: string
    readonly kind: EdgeKind
}

/** What a changed file selects. */
export interface ChangeRule {
    readonly file: string
    /** `everything`: the whole suite; `workspace`: every spec of a workspace, and the graph. */
    readonly rule: 'everything' | 'workspace' | 'graph' | 'none'
    readonly why: string
}

/** The specs to run and the reason for each. */
export interface Selection {
    /** True when the whole suite runs. */
    readonly everything: boolean
    /** Each spec to run and why, sorted by path. Every spec when `everything`. */
    readonly specs: ReadonlyMap<string, string>
    /** The rule of each changed file. */
    readonly changes: readonly ChangeRule[]
}

const SOURCE = /\.(?:ts|tsx|mts|cts)$/u
const SPEC = /(?:\.|_)(?:spec|test)\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/u

/** True for a file that `bun test` runs. */
export function isSpec(path: string): boolean {
    return SPEC.test(path)
}

/** True for a TypeScript source, whose imports the graph reads. */
export function isSource(path: string): boolean {
    return SOURCE.test(path) && !path.endsWith('.d.ts')
}

/**
 * The files whose change runs the whole suite: the install, the configuration
 * of the tests and of TypeScript, and the shared test data. A file of
 * `packages/testing` is a test helper of every workspace.
 */
function runsEverything(path: string): string | undefined {
    const name = baseName(path)
    if (name === 'bun.lock' || name === 'package.json' || name === 'bunfig.toml') {
        return `${name}: the install or the configuration of the tests`
    }
    if (/^tsconfig.*\.json$/u.test(name)) return `${name}: the configuration of TypeScript`
    if (path === 'scripts/test-environment.ts') return 'the preload of every test run'
    if (path === '.nvmrc') return 'the version of Node'
    if (path.startsWith('fixtures/')) return 'a file of the shared fixtures'
    if (path.startsWith('packages/testing/') && !isSpec(path)) {
        return 'a test helper of packages/testing, shared by every workspace'
    }
    return undefined
}

/** The name of a test helper: its change runs every spec of its workspace. */
const HELPER_NAME = /(?:^|[-_.])(?:fixture|fixtures|harness|setup|support)(?:[-_.]|$)/u

/** Files that the tests never read: documentation, editor and assistant settings. */
function neverRead(path: string): boolean {
    return (
        path.endsWith('.md') ||
        baseName(path) === 'LICENSE' ||
        /^(?:documentation|skills|\.vscode|\.claude)\//u.test(path)
    )
}

/** The Rust program and its tool chain: specs that build it with cargo run. */
function isRust(path: string): boolean {
    return (
        path.endsWith('.rs') ||
        path.startsWith('cli/') ||
        path === 'Cargo.toml' ||
        path === 'Cargo.lock' ||
        path === 'rust-toolchain.toml'
    )
}

function baseName(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1)
}

function folderOf(path: string): string {
    const at = path.lastIndexOf('/')
    return at < 0 ? '' : path.slice(0, at)
}

/** A path with `.` and `..` resolved, or undefined when it leaves the root. */
function normalize(path: string): string | undefined {
    const parts: string[] = []
    for (const part of path.split('/')) {
        if (part === '' || part === '.') continue
        if (part === '..') {
            if (parts.length === 0) return undefined
            parts.pop()
        } else {
            parts.push(part)
        }
    }
    return parts.join('/')
}

function join(folder: string, path: string): string | undefined {
    return normalize(folder === '' ? path : `${folder}/${path}`)
}

/**
 * The text of a source without its comments, so that a name in a comment
 * makes no dependency. Strings stay, also the ones of a template.
 */
export function withoutComments(text: string): string {
    let out = ''
    let at = 0
    while (at < text.length) {
        const char = text[at]
        const next = text[at + 1]
        if (char === '/' && next === '/') {
            while (at < text.length && text[at] !== '\n') at += 1
        } else if (char === '/' && next === '*') {
            const end = text.indexOf('*/', at + 2)
            at = end < 0 ? text.length : end + 2
        } else if (char === "'" || char === '"' || char === '`') {
            let end = at + 1
            while (end < text.length && text[end] !== char) {
                if (text[end] === '\\') end += 1
                if (char !== '`' && text[end] === '\n') break
                end += 1
            }
            out += text.slice(at, end + 1)
            at = end + 1
        } else {
            out += char ?? ''
            at += 1
        }
    }
    return out
}

interface Workspace {
    readonly folder: string
    readonly name: string | undefined
    readonly exports: Readonly<Record<string, string>>
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The target of an entry of `exports`: a path, or the `import` or `default` condition. */
function exportTarget(value: unknown): string | undefined {
    if (typeof value === 'string') return value
    if (!isRecord(value)) return undefined
    return exportTarget(value['import']) ?? exportTarget(value['default'])
}

function workspacesOf(repository: Repository): Workspace[] {
    const found: Workspace[] = []
    for (const file of repository.files) {
        if (baseName(file) !== 'package.json' || file === 'package.json') continue
        let manifest: unknown
        try {
            manifest = JSON.parse(repository.text(file))
        } catch {
            manifest = {}
        }
        const exports: Record<string, string> = {}
        let name: string | undefined
        if (isRecord(manifest)) {
            if (typeof manifest['name'] === 'string') name = manifest['name']
            const raw = manifest['exports']
            const single = exportTarget(raw)
            if (single !== undefined) exports['.'] = single
            else if (isRecord(raw)) {
                for (const [key, value] of Object.entries(raw)) {
                    const target = exportTarget(value)
                    if (target !== undefined) exports[key] = target
                }
            }
        }
        found.push({ folder: folderOf(file), name, exports })
    }
    // The longest folder first, so that the first match is the nearest one.
    return found.sort((a, b) => b.folder.length - a.folder.length)
}

/** The dependency graph of a repository: for each file, the files that depend on it. */
export interface Graph {
    /** The files that depend on a file. */
    dependents(file: string): readonly Dependent[]
    /** The folder of the workspace of a file: `''` for the root. */
    workspaceOf(file: string): string
    /** Every spec of a workspace folder. */
    specsOf(workspace: string): readonly string[]
    /** Every spec of the repository. */
    readonly specs: readonly string[]
    /** The text of a source without its comments. */
    code(file: string): string
    /** The sources of the repository. */
    readonly sources: readonly string[]
}

const IMPORT_PATTERNS = [
    /\bfrom\s*['"]([^'"\n]+)['"]/gu,
    /\bimport\s*['"]([^'"\n]+)['"]/gu,
    /\bimport\s*\(\s*['"]([^'"\n]+)['"]\s*\)/gu,
    /\brequire\s*\(\s*['"]([^'"\n]+)['"]\s*\)/gu
]

/** A path in a string: a file that a source reads or runs by its path. */
const PATH_LITERAL =
    /['"`]([\w@./-]+\.(?:ts|tsx|mts|json|jsonl|md|ya?ml|toml|txt|js|mjs|cjs|css|canvas|astro|rs|sh|html|svg|png))['"`]/gu

/** A source that starts a build of its workspace: `bun run build`. */
const RUNS_BUILD = /\[\s*['"]bun['"]\s*,\s*['"]run['"]\s*,\s*['"]build['"]/u

/** Builds the dependency graph of a repository. */
export function dependencyGraph(repository: Repository): Graph {
    const fileSet = new Set(repository.files)
    const workspaces = workspacesOf(repository)
    const sources = repository.files.filter(isSource)
    const specs = repository.files.filter(isSpec).sort()
    const codes = new Map<string, string>()
    const code = (file: string): string => {
        let text = codes.get(file)
        if (text === undefined) {
            text = withoutComments(repository.text(file))
            codes.set(file, text)
        }
        return text
    }
    const workspaceOf = (file: string): string =>
        workspaces.find((one) => file.startsWith(`${one.folder}/`))?.folder ?? ''

    const firstFile = (path: string | undefined): string | undefined => {
        if (path === undefined) return undefined
        for (const candidate of [path, `${path}.ts`, `${path}.tsx`, `${path}/index.ts`]) {
            if (fileSet.has(candidate)) return candidate
        }
        return undefined
    }

    const resolveImport = (from: string, specifier: string): string | undefined => {
        const bare = specifier.replace(/\?.*$/u, '')
        if (bare.startsWith('.')) return firstFile(join(folderOf(from), bare))
        for (const workspace of workspaces) {
            const name = workspace.name
            if (name === undefined || (bare !== name && !bare.startsWith(`${name}/`))) continue
            const key = `.${bare.slice(name.length)}`
            const target = workspace.exports[key]
            if (target !== undefined) return firstFile(join(workspace.folder, target))
            return firstFile(join(workspace.folder, key === '.' ? 'index' : key))
        }
        // `baseUrl` of the root configuration: a path from the root.
        return firstFile(normalize(bare))
    }

    const dependents = new Map<string, Dependent[]>()
    const add = (to: string, file: string, kind: EdgeKind): void => {
        if (to === file) return
        let list = dependents.get(to)
        if (list === undefined) {
            list = []
            dependents.set(to, list)
        }
        if (!list.some((one) => one.file === file)) list.push({ file, kind })
    }

    for (const source of sources) {
        const text = code(source)
        for (const pattern of IMPORT_PATTERNS) {
            for (const match of text.matchAll(pattern)) {
                const target = resolveImport(source, match[1] ?? '')
                if (target !== undefined) add(target, source, 'import')
            }
        }
        const workspace = workspaceOf(source)
        for (const match of text.matchAll(PATH_LITERAL)) {
            const literal = match[1] ?? ''
            for (const base of [folderOf(source), workspace, '']) {
                const target = join(base, literal)
                if (target !== undefined && fileSet.has(target)) {
                    add(target, source, 'path')
                    break
                }
            }
        }
        if (RUNS_BUILD.test(text)) {
            for (const file of repository.files) {
                if (workspaceOf(file) === workspace && !isSpec(file)) add(file, source, 'build')
            }
        }
    }

    return {
        dependents: (file) => dependents.get(file) ?? [],
        workspaceOf,
        specsOf: (workspace) => specs.filter((spec) => workspaceOf(spec) === workspace),
        specs,
        code,
        sources
    }
}

const EDGE_WORDS: Record<EdgeKind, string> = {
    import: 'imports',
    path: 'reads or runs by its path',
    build: 'builds its workspace, which holds'
}

/**
 * Every spec that depends on a file, through any chain of dependents, with a
 * reason that names the file and the last step into the spec.
 */
export function specsReaching(graph: Graph, file: string): Map<string, string> {
    const found = new Map<string, string>()
    const seen = new Set<string>([file])
    // The first step from the changed file, to name it in the reason.
    let queue: { file: string; via: string | undefined; kind: EdgeKind }[] = []
    if (isSpec(file)) found.set(file, `changed: ${file}`)
    for (const one of graph.dependents(file)) {
        queue.push({ file: one.file, via: undefined, kind: one.kind })
    }
    while (queue.length > 0) {
        const next: typeof queue = []
        for (const step of queue) {
            if (seen.has(step.file)) continue
            seen.add(step.file)
            if (isSpec(step.file) && !found.has(step.file)) {
                const through = step.via === undefined ? '' : ` (through ${step.via})`
                found.set(step.file, `${EDGE_WORDS[step.kind]} ${file}${through}`)
            }
            for (const one of graph.dependents(step.file)) {
                if (!seen.has(one.file)) {
                    next.push({ file: one.file, via: step.via ?? step.file, kind: one.kind })
                }
            }
        }
        queue = next
    }
    return found
}

/** The sources whose code names a file: its name in a string. */
function sourcesNaming(graph: Graph, file: string): string[] {
    const name = baseName(file)
    const quoted = [`'${name}'`, `"${name}"`, `/${name}'`, `/${name}"`, `/${name}\``, `\`${name}\``]
    return graph.sources.filter((source) => {
        const text = graph.code(source)
        return text.includes(name) && quoted.some((one) => text.includes(one))
    })
}

/**
 * The specs that a set of changed files can affect. A path of `changed` that
 * is not in the repository was deleted.
 */
export function selectSpecs(repository: Repository, changed: readonly string[]): Selection {
    const graph = dependencyGraph(repository)
    const present = new Set(repository.files)
    const specs = new Map<string, string>()
    const changes: ChangeRule[] = []
    let everything = false

    const select = (found: ReadonlyMap<string, string>): void => {
        for (const [spec, why] of found) if (!specs.has(spec)) specs.set(spec, why)
    }
    const selectWorkspace = (workspace: string, why: string): void => {
        for (const spec of graph.specsOf(workspace)) if (!specs.has(spec)) specs.set(spec, why)
    }
    const workspaceName = (workspace: string): string =>
        workspace === '' ? 'the root (scripts, parity)' : workspace
    const selectNaming = (file: string): number => {
        const naming = sourcesNaming(graph, file)
        for (const source of naming) {
            const found = specsReaching(graph, source)
            for (const [spec, why] of found) {
                if (!specs.has(spec)) {
                    specs.set(
                        spec,
                        spec === source ? `names ${file}` : `${why}, which names ${file}`
                    )
                }
            }
        }
        return naming.length
    }

    for (const file of [...new Set(changed)].sort()) {
        const whole = runsEverything(file)
        if (whole !== undefined) {
            everything = true
            changes.push({ file, rule: 'everything', why: whole })
            continue
        }
        const workspace = graph.workspaceOf(file)
        if (!present.has(file)) {
            if (neverRead(file)) {
                changes.push({ file, rule: 'none', why: 'deleted, and no test reads such a file' })
                continue
            }
            const why = `deleted: the graph no longer has it, every spec of ${workspaceName(workspace)}`
            selectWorkspace(workspace, `deleted ${file}`)
            selectNaming(file)
            changes.push({ file, rule: 'workspace', why })
            continue
        }
        if (isSpec(file)) {
            select(specsReaching(graph, file))
            changes.push({
                file,
                rule: 'graph',
                why: 'a spec: it runs, with the specs that import it'
            })
            continue
        }
        if (isSource(file)) {
            const found = specsReaching(graph, file)
            if (HELPER_NAME.test(baseName(file).replace(SOURCE, ''))) {
                selectWorkspace(workspace, `test helper ${file} of the workspace`)
                select(found)
                changes.push({
                    file,
                    rule: 'workspace',
                    why: `a test helper: every spec of ${workspaceName(workspace)}, and its importers`
                })
            } else if (found.size === 0) {
                selectWorkspace(workspace, `no spec imports ${file}`)
                changes.push({
                    file,
                    rule: 'workspace',
                    why: `no spec reaches it by an import (a dynamic import, a file run by path): every spec of ${workspaceName(workspace)}`
                })
            } else {
                select(found)
                changes.push({
                    file,
                    rule: 'graph',
                    why: `specs that reach it: ${String(found.size)}`
                })
            }
            continue
        }
        // A file that is not TypeScript: a test reads it by its path.
        const reached = specsReaching(graph, file)
        select(reached)
        const naming = selectNaming(file)
        if (isRust(file)) {
            const builders = graph.sources.filter((source) =>
                /['"]cargo['"]/u.test(graph.code(source))
            )
            for (const builder of builders) {
                for (const [spec, why] of specsReaching(graph, builder)) {
                    if (!specs.has(spec)) specs.set(spec, `builds the Rust program: ${why}`)
                }
            }
            if (builders.length === 0) {
                everything = true
                changes.push({ file, rule: 'everything', why: 'Rust, and no source runs cargo' })
            } else {
                changes.push({ file, rule: 'graph', why: 'Rust: the specs that build the program' })
            }
            continue
        }
        if (workspace !== '') {
            selectWorkspace(workspace, `${file} of the workspace, read by its path`)
            changes.push({
                file,
                rule: 'workspace',
                why: `not TypeScript, read by its path: every spec of ${workspace}, and the sources that name it`
            })
        } else if (reached.size > 0 || naming > 0) {
            changes.push({
                file,
                rule: 'graph',
                why: 'the specs that read it by its path or name it'
            })
        } else if (neverRead(file)) {
            changes.push({ file, rule: 'none', why: 'documentation: no test reads it' })
        } else {
            everything = true
            changes.push({ file, rule: 'everything', why: 'no rule and no source names it' })
        }
    }

    // A script of the root that lists every tracked file (`git ls-files`, the
    // check of private files): any change can affect the specs that import it.
    if (changed.length > 0) {
        const listers = graph.sources.filter(
            (source) =>
                graph.workspaceOf(source) === '' && /['"]ls-files['"]/u.test(graph.code(source))
        )
        for (const lister of listers) {
            for (const one of graph.dependents(lister)) {
                if (one.kind === 'import' && isSpec(one.file) && !specs.has(one.file)) {
                    specs.set(one.file, `imports ${lister}, which lists every tracked file`)
                }
            }
        }
    }

    if (everything) {
        const all = new Map<string, string>()
        for (const spec of graph.specs) all.set(spec, specs.get(spec) ?? 'the whole suite')
        return { everything, specs: all, changes }
    }
    const sorted = new Map([...specs].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    return { everything, specs: sorted, changes }
}

function git(root: string, args: readonly string[]): string[] {
    const child = Bun.spawnSync(['git', ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe' })
    if (child.exitCode !== 0) {
        throw new Error(`git ${args.join(' ')} failed: ${child.stderr.toString().trim()}`)
    }
    return child.stdout
        .toString()
        .split('\0')
        .filter((path) => path !== '')
}

/** The working tree of a clone: its tracked and new files, as they are on the disk. */
export function workingTree(root: string): Repository {
    const files = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
    return {
        files: [...new Set(files)].filter((path) => existsSync(joinPath(root, path))),
        text: (path) => readFileSync(joinPath(root, path), 'utf8')
    }
}

/**
 * The files that differ from a base: the commits since the base
 * (`git diff <base>...HEAD`), and the changes that are not committed yet,
 * new files included.
 */
export function changedFiles(root: string, base: string): string[] {
    return [
        ...new Set([
            ...git(root, ['diff', '--name-only', '-z', '--no-renames', `${base}...HEAD`]),
            ...git(root, ['diff', '--name-only', '-z', '--no-renames', 'HEAD']),
            ...git(root, ['ls-files', '-z', '--others', '--exclude-standard'])
        ])
    ].sort()
}

/** The lines of `--list`: the rule of each changed file, then each spec and its reason. */
export function describeSelection(selection: Selection): string {
    const lines = ['Changed files:']
    if (selection.changes.length === 0) lines.push('  (none)')
    for (const change of selection.changes) {
        lines.push(`  ${change.file}`, `      ${change.rule}: ${change.why}`)
    }
    lines.push(
        selection.everything
            ? `Specs: the whole suite (${String(selection.specs.size)})`
            : `Specs: ${String(selection.specs.size)}`
    )
    if (!selection.everything) {
        for (const [spec, why] of selection.specs) lines.push(`  ${spec}`, `      ${why}`)
    }
    return `${lines.join('\n')}\n`
}
