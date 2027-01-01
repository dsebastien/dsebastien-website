import { describe, expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'

// A release holds the files that the author installs: the plugin and the
// command line program of the publishing tool, with their checksums.
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const WORKFLOW = `${ROOT}/.github/workflows/release.yml`

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function recordOf(value: unknown, name: string): Record<string, unknown> {
    if (!isRecord(value)) {
        throw new Error(`${name} is not a mapping`)
    }
    return value
}

async function readWorkflow(): Promise<Record<string, unknown>> {
    return recordOf(Bun.YAML.parse(await Bun.file(WORKFLOW).text()), 'release.yml')
}

async function readJob(name: string): Promise<Record<string, unknown>> {
    return recordOf(recordOf((await readWorkflow())['jobs'], 'jobs')[name], name)
}

/** The version that a file gives: JSON, or the first `version` of a TOML file. */
async function versionOf(path: string): Promise<string | undefined> {
    const text = await Bun.file(`${ROOT}/${path}`).text()
    if (path.endsWith('.json')) {
        const version = recordOf(JSON.parse(text), path)['version']
        return typeof version === 'string' ? version : undefined
    }
    return /^version = "([^"]+)"$/m.exec(text)?.[1]
}

describe('the release workflow', () => {
    test('runs for a version tag, and by hand as a try that publishes nothing', async () => {
        const triggers = recordOf((await readWorkflow())['on'], 'on')
        expect(triggers['push']).toEqual({ tags: ['[0-9]+.[0-9]+.[0-9]+'] })
        expect(Object.keys(triggers).sort()).toEqual(['push', 'workflow_dispatch'])
        expect((await readJob('publish'))['if']).toBe(
            "${{ github.event_name == 'push' && github.ref_type == 'tag' }}"
        )
    })

    test('can write only in the job that publishes', async () => {
        expect((await readWorkflow())['permissions']).toEqual({ contents: 'read' })
        expect((await readJob('program'))['permissions']).toBeUndefined()
        expect((await readJob('plugin'))['permissions']).toBeUndefined()
        expect((await readJob('publish'))['permissions']).toEqual({
            'contents': 'write',
            'id-token': 'write',
            'attestations': 'write'
        })
    })

    test('builds the program for the systems that CI tests it on', async () => {
        const strategy = recordOf((await readJob('program'))['strategy'], 'strategy')
        const include = recordOf(strategy['matrix'], 'matrix')['include']
        const files = Array.isArray(include)
            ? include.filter(isRecord).map((one) => one['file'])
            : []
        expect(files).toEqual([
            'dsebastien-vault-publish-windows-x64.exe',
            'dsebastien-vault-publish-linux-x64'
        ])
    })

    test('pins each action to a commit', async () => {
        const text = await Bun.file(WORKFLOW).text()
        const used = [...text.matchAll(/uses: (\S+)/g)].map((match) => match[1] ?? '')
        expect(used.length).toBeGreaterThan(5)
        expect(used.filter((one) => !/@[0-9a-f]{40}$/.test(one))).toEqual([])
    })

    test('uses the Rust version of rust-toolchain.toml', async () => {
        const toolchain = await Bun.file(`${ROOT}/rust-toolchain.toml`).text()
        const channel = /^channel = "([^"]+)"$/m.exec(toolchain)?.[1]
        expect(await Bun.file(WORKFLOW).text()).toContain(`toolchain: ${String(channel)}`)
    })

    test('puts no expression in a script: a tag name is never code', async () => {
        const jobs = Object.values(recordOf((await readWorkflow())['jobs'], 'jobs')).filter(
            isRecord
        )
        const scripts = jobs
            .flatMap((job) => (Array.isArray(job['steps']) ? job['steps'].filter(isRecord) : []))
            .map((step) => step['run'])
            .filter((run) => typeof run === 'string')
        expect(scripts.filter((run) => run.includes('${{'))).toEqual([])
    })
})

describe('the version', () => {
    test('is the same in every package, in the plugin and in the program', async () => {
        const version = await versionOf('package.json')
        const files = [
            'apps/plugin/manifest.json',
            'apps/plugin/package.json',
            'apps/site/package.json',
            'cli/Cargo.toml',
            'packages/deploy-progress/package.json',
            'packages/resolver/package.json',
            'packages/testing/package.json'
        ]
        const found = await Promise.all(files.map(async (file) => [file, await versionOf(file)]))
        expect(found).toEqual(files.map((file) => [file, version]))
        const locked = [
            ...(await Bun.file(`${ROOT}/bun.lock`).text()).matchAll(
                /"name": "@dsebastien-website\/[^"]+",\s+"version": "([^"]+)"/g
            )
        ].map((match) => match[1])
        expect(locked).toEqual(
            ['plugin', 'site', 'deploy-progress', 'resolver', 'testing'].map(() => version)
        )
        expect(await Bun.file(`${ROOT}/Cargo.lock`).text()).toContain(
            `name = "dsebastien-vault-publish"\nversion = "${String(version)}"`
        )
    })
})
