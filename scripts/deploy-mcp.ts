import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { takeDeployHook } from '../apps/site/worker/cloud-deploy.ts'
import { deployToken, targetFrom } from '../apps/site/worker/deployment.ts'
import { mcpConfiguration } from '../apps/site/worker/mcp/deployment.ts'
import { MCP_PATH } from '../apps/site/worker/mcp/server.ts'

// The deployment of the MCP server of the site (issue 23, MCP-03): a Worker of
// its own, on the path `/-/mcp` of the host of a target.
//
//     bun run deploy:mcp --target <file> [--dry-run] [--production]
//
// The Worker of the site must be on the host first: the server reads the site
// through it. `--dry-run` writes the configuration and builds the Worker, and
// changes nothing on the host. A target that is not a preview is refused
// without `--production`. The token comes from the same variables as for
// `bun run deploy`. The revert is `wrangler rollback`, or the removal of the
// Worker: the site does not depend on it.

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SITE = join(ROOT, 'apps', 'site')
const WRANGLER = join(SITE, 'node_modules', '.bin', 'wrangler')

// The same env file as a deployment can hold the deploy hook: no child of this command gets it.
takeDeployHook(process.env)

async function main(): Promise<void> {
    const { values } = parseArgs({
        args: Bun.argv.slice(2),
        options: {
            'target': { type: 'string' },
            'dry-run': { type: 'boolean', default: false },
            'production': { type: 'boolean', default: false }
        },
        strict: true
    })
    if (values.target === undefined) {
        throw new Error('--target <file> is required')
    }
    const target = targetFrom(JSON.parse(await readFile(resolve(values.target), 'utf8')))
    const configuration = mcpConfiguration(target, join(SITE, 'worker', 'mcp', 'worker.ts'), {
        production: values.production
    })
    const token = deployToken(process.env)
    if (token === undefined && !values['dry-run']) {
        throw new Error('NOTES_DEPLOY_CLOUDFLARE_API_TOKEN and CLOUDFLARE_API_TOKEN are not set')
    }
    // The folder is one that git ignores: the file names the account and the host.
    const folder = join(ROOT, '.cache', 'deploy', configuration.name)
    await mkdir(folder, { recursive: true })
    const file = join(folder, 'wrangler.json')
    await writeFile(file, JSON.stringify(configuration, null, 4))
    const child = Bun.spawn(
        [
            WRANGLER,
            'deploy',
            '--config',
            file,
            ...(values['dry-run'] ? ['--dry-run', '--outdir', join(folder, 'out')] : [])
        ],
        {
            cwd: ROOT,
            env: {
                ...process.env,
                CLOUDFLARE_ACCOUNT_ID: target.accountId,
                ...(token === undefined ? {} : { CLOUDFLARE_API_TOKEN: token })
            },
            stdio: ['ignore', 'inherit', 'inherit']
        }
    )
    const code = await child.exited
    if (code !== 0) {
        throw new Error(`wrangler deploy ended with the code ${String(code)}`)
    }
    if (!values['dry-run']) {
        process.stdout.write(`the MCP server is at https://${target.host}${MCP_PATH}\n`)
    }
}

await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
})
