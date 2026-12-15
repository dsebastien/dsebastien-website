import { fileURLToPath } from 'node:url'

// The one way that a test builds the site (`bun run build` of `apps/site`).
//
// `bun test` sets NODE_ENV to `test`, and a build inherits it. Vite then
// takes the build for one of development (`import.meta.env.DEV` is true), and
// `publishedSite()` reads the content store again at each question instead of
// once: the same site in up to three times the time (the site of the page
// budgets: 41 s against 12 s alone on Windows). A deploy builds with
// `production`, so a test builds with it too. No code of the site reads
// NODE_ENV, `import.meta.env.PROD` or `import.meta.env.MODE`, and the only
// reads of `import.meta.env.DEV` are that one and the same one of
// `buildVaultStats()` (the stats file, issue 58): no test relies on a branch
// of development. The 45 builds of the specs gave the same output folders, byte
// for byte, with both values.

/** The folder of the site, where its build runs. */
const SITE = fileURLToPath(new URL('..', import.meta.url))

type Output = 'ignore' | 'pipe' | 'inherit'

/** How a test builds the site. */
export interface SiteBuildOptions<Out extends Output, Err extends Output> {
    /** The variables of the build, over the ones of `base`. */
    readonly env?: Readonly<Record<string, string | undefined>>
    /** The environment that the build starts from: the one of this process by default. */
    readonly base?: Readonly<Record<string, string | undefined>>
    readonly stdout: Out
    readonly stderr: Err
}

/** Starts a build of the site into `outDir`, as a deploy builds it (NODE_ENV `production`). */
export function startSiteBuild<Out extends Output, Err extends Output>(
    outDir: string,
    options: SiteBuildOptions<Out, Err>
): Bun.Subprocess<'ignore', Out, Err> {
    return Bun.spawn(['bun', 'run', 'build', '--outDir', outDir], {
        cwd: SITE,
        env: { ...(options.base ?? process.env), NODE_ENV: 'production', ...options.env },
        stdin: 'ignore',
        stdout: options.stdout,
        stderr: options.stderr
    })
}
