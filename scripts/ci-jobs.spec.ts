import { describe, expect, test } from 'bun:test'
import type { Repository } from './affected-specs.ts'
import { decideJobs, runsEverything } from './ci-jobs.ts'

// The rule of the paths of CI (issue 249), on a small invented repository.
const FILES: Record<string, string> = {
    'package.json': '{}',
    'bun.lock': '',
    'Cargo.lock': '',
    'Cargo.toml': '[workspace]\n',
    'cli/src/main.rs': 'const TOOLS: &str = include_str!("../../apps/plugin/src/tools.json");\n',
    'apps/plugin/package.json': '{ "name": "@x/plugin" }',
    'apps/plugin/src/tools.json': '[]',
    'apps/plugin/src/app/view.ts': "import { publish } from '../publishing/tool.ts'\n",
    'apps/plugin/src/app/view.spec.ts': "import './view.ts'\n",
    'apps/plugin/src/publishing/tool.ts': 'export const publish = 1\n',
    'apps/site/package.json':
        '{ "name": "@x/site", "dependencies": { "@x/resolver": "workspace:*" } }',
    'apps/site/astro.config.ts': 'export default {}',
    'packages/resolver/src/words.json': '[]',
    'packages/deep/package.json': '{ "name": "@x/deep" }',
    'packages/deep/src/index.ts': 'export const deep = 1',
    'packages/deep/src/data.json': '{}',
    'packages/other/package.json': '{ "name": "@x/other" }',
    'packages/other/src/index.ts': 'export const other = 1',
    'bunfig.toml': '',
    'tsconfig.json': '{}',
    'eslint.config.ts': 'export default []',
    'prettier.config.cjs': 'module.exports = {}',
    'apps/site/src/page.astro': '<p></p>\n',
    'apps/site/src/page.spec.ts': "import './page.astro'\n",
    'packages/resolver/package.json':
        '{ "name": "@x/resolver", "exports": "./src/index.ts", "dependencies": { "@x/deep": "workspace:*" } }',
    'packages/resolver/src/index.ts': 'export const one = 1\n',
    'packages/resolver/src/used.ts': "import { one } from './index.ts'\nexport const two = one\n",
    'apps/site/src/uses.ts': "import { one } from '@x/resolver'\nexport const three = one\n",
    'scripts/fixture-site.ts':
        "import { publish } from '../apps/plugin/src/publishing/tool.ts'\nexport const site = publish\n",
    'scripts/ui-tests.ts': "import { site } from './fixture-site.ts'\nexport const ui = site\n",
    'scripts/deploy.ts': "Bun.spawn(['bun', 'run', 'build'])\n",
    'fixtures/vault/Note.md': 'text\n',
    'parity/parity.spec.ts': '',
    '.github/workflows/ci.yml': '',
    'AGENTS.md': ''
}

const REPOSITORY: Repository = {
    files: Object.keys(FILES),
    text: (path) => FILES[path] ?? ''
}

function jobs(...changed: string[]): { rust: boolean; ui: boolean } {
    const decision = decideJobs(REPOSITORY, changed)
    return { rust: decision.rust.run, ui: decision.ui.run }
}

describe('the jobs that a branch can affect', () => {
    test('a change of the plugin alone skips the jobs rust and ui', () => {
        expect(jobs('apps/plugin/src/app/view.ts', 'apps/plugin/src/app/view.spec.ts')).toEqual({
            rust: false,
            ui: false
        })
    })

    test('the publishing logic reaches the fixture site of the UI tests', () => {
        expect(jobs('apps/plugin/src/publishing/tool.ts')).toEqual({ rust: false, ui: true })
    })

    test('a file of the site runs the job ui, a spec of the site does not', () => {
        expect(jobs('apps/site/src/page.astro')).toEqual({ rust: false, ui: true })
        expect(jobs('apps/site/src/page.spec.ts')).toEqual({ rust: false, ui: false })
    })

    test('a package that the site imports runs the job ui', () => {
        expect(jobs('packages/resolver/src/index.ts')).toEqual({ rust: false, ui: true })
    })

    test('the Rust program and a file that it includes run the job rust', () => {
        expect(jobs('cli/src/main.rs')).toEqual({ rust: true, ui: false })
        expect(jobs('Cargo.toml')).toEqual({ rust: true, ui: false })
        expect(jobs('apps/plugin/src/tools.json')).toEqual({ rust: true, ui: false })
    })

    test('a file of a package that the site depends on runs the job ui, also with no import', () => {
        expect(jobs('packages/resolver/src/words.json')).toEqual({ rust: false, ui: true })
        // Through the dependencies of a dependency.
        expect(jobs('packages/deep/src/data.json')).toEqual({ rust: false, ui: true })
        expect(jobs('packages/other/src/index.ts')).toEqual({ rust: false, ui: false })
    })

    test('the edges of a build of the root do not run the job ui', () => {
        expect(jobs('scripts/deploy.ts')).toEqual({ rust: false, ui: false })
    })

    test('documentation runs neither job', () => {
        expect(jobs('AGENTS.md')).toEqual({ rust: false, ui: false })
    })

    test.each([
        'fixtures/vault/Note.md',
        'parity/parity.spec.ts',
        '.github/workflows/ci.yml',
        'scripts/ci-jobs.ts',
        'bun.lock',
        'Cargo.lock',
        'package.json',
        'apps/site/package.json',
        'bunfig.toml',
        'tsconfig.json',
        'apps/site/tsconfig.json',
        'tsconfig.spec.json',
        'eslint.config.ts',
        'prettier.config.cjs',
        'commitlint.config.ts',
        'apps/site/astro.config.ts',
        'apps/plugin/vite.config.ts'
    ])('%s runs every job', (file) => {
        expect(jobs('AGENTS.md', file)).toEqual({ rust: true, ui: true })
    })
})

describe('the runs that run every job', () => {
    test.each([
        ['push', 'refs/heads/main', true],
        ['push', 'refs/tags/v1.0.0', true],
        ['workflow_dispatch', 'refs/heads/topic', true],
        ['push', 'refs/heads/topic', false]
    ])('%s of %s: %p', (event, ref, expected) => {
        expect(runsEverything({ GITHUB_EVENT_NAME: event, GITHUB_REF: ref })).toBe(expected)
    })
})
