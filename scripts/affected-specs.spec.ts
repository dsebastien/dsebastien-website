import { describe, expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'
import {
    dependencyGraph,
    selectSpecs,
    withoutComments,
    workingTree,
    type Repository
} from './affected-specs.ts'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

/** A small invented repository: two apps, a shared package, a test helper package, scripts. */
const FILES: Record<string, string> = {
    'package.json': '{"workspaces": ["apps/*", "packages/*"]}',
    'bun.lock': '',
    'bunfig.toml': '',
    'README.md': '# Readme\n',
    'Dockerfile': 'FROM scratch\n',
    'compose.yaml': 'services: {}\n',
    'documentation/plan.md': '# Plan\n',
    'cli/src/main.rs': 'fn main() {}\n',
    'fixtures/vault/Note.md': 'A note\n',
    'packages/shared/package.json':
        '{"name": "@example/shared", "exports": {".": "./src/index.ts"}}',
    'packages/shared/src/index.ts': "export { slug } from './slug.ts'\n",
    'packages/shared/src/slug.ts': 'export const slug = (text: string) => text\n',
    'packages/shared/src/slug.spec.ts': "import { slug } from './slug.ts'\n",
    'packages/testing/package.json':
        '{"name": "@example/testing", "exports": {".": "./src/index.ts"}}',
    'packages/testing/src/index.ts': 'export const vault = 1\n',
    'apps/tool/package.json': '{"name": "@example/tool"}',
    'apps/tool/src/leaf.ts': 'export const leaf = 1\n',
    'apps/tool/src/middle.ts': "import { leaf } from './leaf'\nexport const middle = leaf\n",
    'apps/tool/src/top.ts':
        "import { middle } from './middle.ts'\nimport { slug } from '@example/shared'\n",
    'apps/tool/src/leaf.spec.ts': "import { leaf } from './leaf.ts'\n",
    'apps/tool/src/top.spec.ts':
        "import { top } from './top.ts'\nimport { vault } from '@example/testing'\n",
    'apps/tool/src/alone.ts': '// Loaded by a dynamic import.\nexport const alone = 1\n',
    'apps/tool/src/tools.json': '[]',
    'apps/tool/src/tools.ts': "import tools from './tools.json'\nexport { tools }\n",
    'apps/tool/src/tools.spec.ts': "import { tools } from './tools.ts'\n",
    'apps/tool/src/run-setup.ts': 'export const setUp = 1\n',
    'apps/tool/src/cli.spec.ts':
        "// Names leaf.ts in a comment only: './leaf.ts'\nBun.spawn(['bun', 'scripts/run.ts'])\n",
    'apps/tool/scripts/run.ts': 'export {}\n',
    'apps/site/package.json': '{"name": "@example/site"}',
    'apps/site/src/page.astro': '---\n---\n<p>Page</p>\n',
    'apps/site/src/page-data.ts': "import { slug } from '@example/shared'\n",
    'apps/site/src/build.spec.ts': "Bun.spawn(['bun', 'run', 'build'], { cwd: SITE })\n",
    'apps/site/src/format.spec.ts': "import { x } from './format.ts'\n",
    'apps/site/src/format.ts': 'export const x = 1\n',
    'scripts/check.ts': "const files = ['ls-files']\nexport const ci = 'compose.yaml'\n",
    'scripts/check.spec.ts': "import { ci } from './check.ts'\n",
    'parity/harness.ts': "export const build = ['cargo', 'build']\n",
    'parity/parity.spec.ts': "import { build } from './harness.ts'\n"
}

function repository(files: Record<string, string> = FILES): Repository {
    return {
        files: Object.keys(files),
        text: (path) => {
            const text = files[path]
            if (text === undefined) throw new Error(`no file ${path}`)
            return text
        }
    }
}

function specsFor(...changed: string[]): string[] {
    return [...selectSpecs(repository(), changed).specs.keys()]
}

/** The specs that every change selects: a script that lists every tracked file. */
const ALWAYS = ['scripts/check.spec.ts']

describe('choice of the affected specs', () => {
    test('a leaf selects every spec that imports it, directly or through other files', () => {
        expect(specsFor('apps/tool/src/leaf.ts')).toEqual([
            'apps/tool/src/leaf.spec.ts',
            'apps/tool/src/top.spec.ts',
            ...ALWAYS
        ])
    })

    test('a file of a package reaches the specs of other workspaces through its alias', () => {
        const selection = selectSpecs(repository(), ['packages/shared/src/slug.ts'])
        expect([...selection.specs.keys()]).toEqual([
            'apps/site/src/build.spec.ts',
            'apps/tool/src/top.spec.ts',
            'packages/shared/src/slug.spec.ts',
            ...ALWAYS
        ])
        expect(selection.specs.get('apps/tool/src/top.spec.ts')).toBe(
            'imports apps/tool/src/top.ts, which depends on packages/shared/src/slug.ts'
        )
        expect(selection.everything).toBe(false)
    })

    test('a spec that starts a build of its workspace depends on every file of it', () => {
        expect(specsFor('apps/site/src/page.astro')).toContain('apps/site/src/build.spec.ts')
        expect(specsFor('apps/site/src/format.ts')).toEqual([
            'apps/site/src/build.spec.ts',
            'apps/site/src/format.spec.ts',
            ...ALWAYS
        ])
    })

    test('a changed spec runs itself', () => {
        expect(specsFor('apps/tool/src/leaf.spec.ts')).toEqual([
            'apps/tool/src/leaf.spec.ts',
            ...ALWAYS
        ])
    })

    test('a file that a source runs by its path selects that source', () => {
        expect(specsFor('apps/tool/scripts/run.ts')).toEqual([
            'apps/tool/src/cli.spec.ts',
            ...ALWAYS
        ])
    })

    test('a path in a comment makes no dependency', () => {
        expect(specsFor('apps/tool/src/leaf.ts')).not.toContain('apps/tool/src/cli.spec.ts')
    })

    test('the install, the test configuration and the fixtures run the whole suite', () => {
        for (const file of [
            'bun.lock',
            'bunfig.toml',
            'package.json',
            'apps/tool/package.json',
            'fixtures/vault/Note.md',
            'packages/testing/src/index.ts'
        ]) {
            const selection = selectSpecs(repository(), [file])
            expect(selection.everything).toBe(true)
            expect(selection.specs.size).toBe(dependencyGraph(repository()).specs.length)
            expect(selection.changes[0]?.rule).toBe('everything')
        }
    })

    test('a test helper runs every spec of its workspace', () => {
        const selection = selectSpecs(repository(), ['apps/tool/src/run-setup.ts'])
        expect(selection.changes[0]?.rule).toBe('workspace')
        expect([...selection.specs.keys()]).toEqual([
            'apps/tool/src/cli.spec.ts',
            'apps/tool/src/leaf.spec.ts',
            'apps/tool/src/tools.spec.ts',
            'apps/tool/src/top.spec.ts',
            ...ALWAYS
        ])
    })

    test('a source that no spec reaches runs every spec of its workspace', () => {
        const selection = selectSpecs(repository(), ['apps/tool/src/alone.ts'])
        expect(selection.changes[0]?.rule).toBe('workspace')
        expect(selection.specs.size).toBe(4 + ALWAYS.length)
    })

    test('a file that is not TypeScript runs every spec of its workspace', () => {
        const selection = selectSpecs(repository(), ['apps/tool/src/tools.json'])
        expect(selection.changes[0]?.rule).toBe('workspace')
        expect(selection.specs.get('apps/tool/src/tools.spec.ts')).toBe(
            'imports apps/tool/src/tools.ts, which depends on apps/tool/src/tools.json'
        )
        expect(selection.specs.size).toBe(4 + ALWAYS.length)
    })

    test('a file of the root runs the specs of the sources that name it', () => {
        const selection = selectSpecs(repository(), ['compose.yaml'])
        expect(selection.everything).toBe(false)
        expect([...selection.specs.keys()]).toEqual(['scripts/check.spec.ts'])
        expect(selection.changes[0]?.rule).toBe('graph')
    })

    test('a file of the root that no source names runs the whole suite', () => {
        expect(selectSpecs(repository(), ['Dockerfile']).everything).toBe(true)
    })

    test('documentation runs no spec but the ones of every change', () => {
        const selection = selectSpecs(repository(), ['README.md', 'documentation/plan.md'])
        expect(selection.everything).toBe(false)
        expect([...selection.specs.keys()]).toEqual(ALWAYS)
        expect(selection.changes.map((change) => change.rule)).toEqual(['none', 'none'])
    })

    test('Rust runs the specs that build the program with cargo', () => {
        expect(specsFor('cli/src/main.rs')).toEqual(['parity/parity.spec.ts', ...ALWAYS])
    })

    test('a deleted file runs every spec of its workspace', () => {
        const selection = selectSpecs(repository(), ['apps/site/src/gone.ts'])
        expect(selection.changes[0]?.rule).toBe('workspace')
        expect([...selection.specs.keys()]).toEqual([
            'apps/site/src/build.spec.ts',
            'apps/site/src/format.spec.ts',
            ...ALWAYS
        ])
    })

    test('no change selects no spec', () => {
        expect(selectSpecs(repository(), []).specs.size).toBe(0)
    })

    test('comments go, strings stay', () => {
        expect(withoutComments("const a = '// not a comment' // a comment\n/* b */ x")).toBe(
            "const a = '// not a comment' \n x"
        )
    })
})

describe('choice of the affected specs on this repository', () => {
    test('a change of a leaf of the publishing logic selects its spec, not the whole suite', () => {
        const selection = selectSpecs(workingTree(ROOT), [
            'apps/plugin/src/publishing/folder-tree.ts'
        ])
        expect(selection.everything).toBe(false)
        expect(selection.specs.has('apps/plugin/src/publishing/folder-tree.spec.ts')).toBe(true)
        expect(selection.specs.size).toBeLessThan(
            dependencyGraph(workingTree(ROOT)).specs.length / 4
        )
    })
})
