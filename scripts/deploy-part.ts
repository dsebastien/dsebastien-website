import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { DEPLOYMENT_RECORD_FILE, MAP_HEAD_FILE, mapHeadFrom } from '@dsebastien-website/resolver'
import { hostVariable, isCloudBuild, releaseVariable } from '../apps/site/src/build-environment.ts'
import { PART_OUTPUT_VARIABLE, PART_VARIABLE } from '../apps/site/src/part/part.ts'
import {
    analyticsVariable,
    buildHeapVariable,
    checkOutput,
    checkOutputLimits,
    checkOutputPolicy,
    deployToken,
    hostedFiles,
    targetFrom,
    withoutTokens,
    type DeployTarget
} from '../apps/site/worker/deployment.ts'
import {
    NAME_REPLACED,
    PART,
    PART_ASSETS_IGNORE,
    partConfiguration,
    partEnvironment,
    partHeadersFile,
    partRefusal
} from '../apps/site/worker/part-deployment.ts'

// The deployment of the French part as a second Worker of a preview host
// (prototype of issue 309). It touches the Worker of the part only: see the
// guard `partRefusal()` and `partEnvironment()`.
//
//     bun scripts/deploy-part.ts --target <file> --content-store <copy> --work <folder>
//                                [--salt <text>] [--built] [--dry-run] [--revision <commit>]
//
// `--work` gets the store of the part and its output (about 2.5 GB). It is on
// the disk of the clone: Astro moves files from one to the other. `--built`
// deploys the output that is there. `--dry-run` checks the bundle with
// wrangler and reaches no host. The token comes from the same variables as for
// `bun run deploy`. Nothing is written into the content store, the attachment
// storage or the Worker of the site.

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SITE = join(ROOT, 'apps', 'site')
const WRANGLER = join(SITE, 'node_modules', '.bin', 'wrangler')

const started = performance.now()
function say(text: string): void {
    process.stdout.write(
        `[part +${((performance.now() - started) / 1000).toFixed(0).padStart(4)}s] ${text}\n`
    )
}

/** Runs a command; its lines pass `show`. It gives the whole output. */
async function run(
    command: string[],
    environment: Record<string, string | undefined>,
    show: (line: string) => boolean = () => true
): Promise<string> {
    const child = Bun.spawn(command, {
        cwd: ROOT,
        env: environment,
        stdio: ['ignore', 'pipe', 'pipe']
    })
    let all = ''
    const read = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
        const decoder = new TextDecoder()
        const reader = stream.getReader()
        let rest = ''
        for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
            const text = decoder.decode(chunk.value, { stream: true })
            all += text
            const lines = `${rest}${text}`.split('\n')
            rest = lines.pop() ?? ''
            for (const line of lines) if (show(line)) say(line)
        }
        if (rest !== '' && show(rest)) say(rest)
    }
    const code = await Promise.all([read(child.stdout), read(child.stderr), child.exited]).then(
        (done) => done[2]
    )
    if (code !== 0) throw new Error(`${command[1] ?? ''} ended with the code ${String(code)}`)
    return all
}

/** The text of a file of the host, fresh. `undefined` when it does not answer 200. */
async function hostText(url: string): Promise<string | undefined> {
    const answer = await fetch(url, {
        cache: 'no-store',
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000)
    })
    return answer.status === 200 ? await answer.text() : undefined
}

/**
 * The lines of a build that name no note: the steps of Astro and of the
 * integrations. Others can read the log of a build at Cloudflare (R199), so
 * only these pass there; on a machine the errors pass too.
 */
const PUBLIC_LINE =
    /^\S*\s*\S*\[(?:content|types|build|vite|part-prefix|search-index|content-sync-lock)\]|page\(s\) built|Completed in/u

async function main(): Promise<void> {
    const { values } = parseArgs({
        args: Bun.argv.slice(2),
        options: {
            'target': { type: 'string' },
            'content-store': { type: 'string' },
            'work': { type: 'string' },
            'salt': { type: 'string', default: '' },
            'revision': { type: 'string' },
            'built': { type: 'boolean', default: false },
            'dry-run': { type: 'boolean', default: false }
        },
        strict: true
    })
    const { 'content-store': given, 'work': workFolder, 'dry-run': dryRun } = values
    if (values.target === undefined || given === undefined || workFolder === undefined) {
        throw new Error('--target, --content-store and --work are required')
    }
    const target: DeployTarget = targetFrom(JSON.parse(await readFile(values.target, 'utf8')))
    if (!target.noindex) throw new Error('the part goes to a preview host only (noindex)')
    const token = deployToken(process.env)
    if (!dryRun && token === undefined) throw new Error('no token: see `bun run deploy`')
    const store = resolve(given)
    const work = resolve(workFolder)
    const partStore = join(work, `store-${PART}`)
    const files = join(work, 'out')
    const dist = join(files, PART)
    const git = async (folder: string): Promise<string> =>
        (await Bun.$`git -C ${folder} --no-optional-locks rev-parse HEAD`.text()).trim()
    const content = values.revision ?? (await git(store))
    const site = await git(ROOT)
    const secretless = withoutTokens(process.env)

    if (!values.built) {
        say('the store of the part')
        await run(
            [
                'bun',
                join(ROOT, 'scripts', 'part-store.ts'),
                '--from',
                store,
                '--to',
                partStore,
                '--salt',
                values.salt
            ],
            secretless
        )
        say('the build of the part')
        await run(
            ['bun', 'run', 'build:site'],
            {
                ...secretless,
                CONTENT_STORE: partStore,
                [PART_VARIABLE]: PART,
                [PART_OUTPUT_VARIABLE]: dist,
                ...analyticsVariable(target),
                ...hostVariable(target.host),
                ...releaseVariable({ content, site }),
                ...buildHeapVariable(process.env)
            },
            (line) => PUBLIC_LINE.test(line) || (!isCloudBuild() && /error/iu.test(line))
        )
    }

    say('the checks of the output')
    const refusal =
        (await checkOutput(dist)) ?? (await checkOutputPolicy(dist)) ?? (await limits(dist))
    if (refusal !== undefined) throw new Error(refusal)
    await writeFile(join(files, '_headers'), partHeadersFile())
    await writeFile(join(files, '.assetsignore'), PART_ASSETS_IGNORE)
    const record = join(dist, ...DEPLOYMENT_RECORD_FILE.split('/'))
    await writeFile(record, '{}')
    const count = await hostedFiles(dist)
    const builtAt = `${new Date().toISOString().slice(0, 19)}Z`
    await writeFile(
        record,
        `${JSON.stringify({ contentRevision: content, siteRevision: site, builtAt, files: count }, null, 4)}\n`
    )
    const head = mapHeadFrom(
        JSON.parse(await readFile(join(dist, ...MAP_HEAD_FILE.split('/')), 'utf8')) as unknown
    )
    const main = join(SITE, 'worker', 'part-worker.ts')
    const configuration = join(work, 'wrangler.json')
    await writeFile(
        configuration,
        `${JSON.stringify(partConfiguration(target, { main, files }, head.parts), null, 4)}\n`
    )
    // The guard reads the file that wrangler reads, not the value that made it.
    const wrong = partRefusal(target, JSON.parse(await readFile(configuration, 'utf8')))
    if (wrong !== undefined) throw new Error(`refused: ${wrong}`)
    say(`${String(count)} files for the Worker of the part; the configuration names it alone`)

    const environment = partEnvironment({
        ...secretless,
        CLOUDFLARE_ACCOUNT_ID: target.accountId,
        NODE_OPTIONS: process.env['NODE_OPTIONS'] ?? '--max-old-space-size=4096'
    })
    // The dry run comes first, always: wrangler says when another name takes the place of ours.
    const bundle = join(work, 'bundle')
    await rm(bundle, { recursive: true, force: true })
    await mkdir(bundle, { recursive: true })
    const checked = await run(
        [WRANGLER, 'deploy', '--config', configuration, '--dry-run', '--outdir', bundle],
        // The log of a dry run has a line per file, which takes minutes on Windows.
        { ...environment, WRANGLER_WRITE_LOGS: 'false' }
    )
    if (NAME_REPLACED.test(checked)) {
        throw new Error('refused: wrangler takes the name of another Worker')
    }
    const size = (await stat(join(bundle, 'part-worker.js'))).size
    say(`the bundle of the Worker: ${String(size)} bytes before compression`)
    if (dryRun) {
        say('a dry run: nothing went to the host')
        return
    }

    // The Worker of the site is read before and after: its release must not move.
    const siteRecord = `https://${target.host}/${DEPLOYMENT_RECORD_FILE}`
    const before = await hostText(siteRecord)
    if (before === undefined) throw new Error('the site of the host gives no deployment record')
    say('the upload and the deployment of the part')
    const deployed = await run([WRANGLER, 'deploy', '--config', configuration], {
        ...environment,
        CLOUDFLARE_API_TOKEN: token
    })
    if (NAME_REPLACED.test(deployed)) {
        throw new Error('ALARM: wrangler deployed another Worker than the one of the part')
    }
    const partRecord = `https://${target.host}/${PART}/${DEPLOYMENT_RECORD_FILE}`
    for (let tries = 1; ; tries += 1) {
        const live = await hostText(partRecord).catch(() => undefined)
        if (live !== undefined && live.includes(builtAt)) break
        if (tries === 40) throw new Error('the part is not online after 2 minutes')
        await Bun.sleep(3000)
    }
    const after = await hostText(siteRecord)
    if (after !== before) throw new Error('ALARM: the record of the site of the host changed')
    say(`the part is online with ${String(count)} files; the record of the site did not change`)
}

async function limits(dist: string): Promise<string | undefined> {
    return await checkOutputLimits(dist)
}

await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
})
