import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import { SITE_ORIGIN } from '@dsebastien-website/resolver'
import { defineConfig } from 'astro/config'
import { brotliCopies } from './src/brotli-copies.ts'
import { linkPreviewFiles } from './src/link-previews/build-previews.ts'
import { resolverMapParts } from './src/map-parts.ts'
import { pagePolicyFile } from './src/page-policy.ts'
import { partClientPaths } from './src/part/client-paths.ts'
import { PART_OUTPUT_VARIABLE, partOfBuild } from './src/part/part.ts'
import { partPrefix } from './src/part/prefix.ts'
import { pageScriptFile } from './src/page-script.ts'
import { serviceWorkerFile } from './src/pwa/worker-file.ts'
import { soundsFolder } from './src/music/sounds-integration.ts'
import { markdownProcessor } from './src/rendering/markup.ts'
import { searchIndex } from './src/search/search-index.ts'
import { selfContainedPages } from './src/self-contained.ts'
import { siteChecks } from './src/site-checks.ts'
import { contentSyncLock, syncLockFolder } from './src/content-sync-lock.ts'
import { buildConcurrency, testCacheFolder } from './src/build-environment.ts'

// A build that a test starts has a cache folder of its own; a build of real
// notes has the default cache of Astro (`src/build-environment.ts`).
const cacheFolder = testCacheFolder()

// The part of the site that this build makes (prototype of issue 309).
const part = partOfBuild()
const partOutput = process.env[PART_OUTPUT_VARIABLE] ?? ''

export default defineConfig({
    // The canonical host of the site: the canonical link of each page names it.
    site: SITE_ORIGIN,
    ...(cacheFolder === undefined ? {} : { cacheDir: cacheFolder }),
    ...(part === undefined || partOutput === '' ? {} : { outDir: partOutput }),
    // One file per page, with no folder and no slash at the end: the resolver
    // decides which URL leads to which file, not the layout of the output.
    // The pages that the build renders at once come from SITE_BUILD_CONCURRENCY
    // (issue 232, R157; a wrong value stops the build).
    build: { format: 'file', concurrency: buildConcurrency() },
    markdown: {
        // The remark processor with the parser of Obsidian and the steps of the
        // site (R50, `src/rendering/markup.ts`). The code is highlighted with
        // classes by those steps, after the allow list (REN-06, REN-15).
        processor: markdownProcessor(),
        syntaxHighlight: false
    },
    // The images of the link cards go from their cache into the output
    // (CARD-06, issue 86). The build does not check the HTML budget of the
    // note pages (R57): `bun run budgets:pages` does (issue 202). A missing title or description, or a shared title, stops the build
    // (IDX-04, IDX-05, R61); a shared description (R102), a note too far from
    // the home page (NAV-07) and a link to no page (R65) are warnings. Then the full-text index
    // of the note pages is written (SRCH-01, R63), and the server error page
    // gets its style inside it (NAV-20, R64). The resolver map is cut into
    // parts, which the hosts read (issue 121, R94). The Content Security
    // Policy of the pages gets the hashes of their inline scripts and styles
    // (SEC-01, issue 79). The service worker gets the version of the build
    // and the files of the offline page (issue 109). The instrument files of
    // the music go into the output (REN-07, PERF-21). The data of the graph
    // gets a Brotli copy (issue 228).
    integrations: [
        // A build that a test starts syncs the content alone: the syncs share `.astro/`.
        contentSyncLock(
            syncLockFolder(fileURLToPath(new URL('.', import.meta.url))),
            cacheFolder !== undefined
        ),
        // The shared script of the pages comes first: the steps after it read the output (issue 232).
        pageScriptFile(),
        linkPreviewFiles(),
        siteChecks(),
        searchIndex(),
        selfContainedPages(),
        // A part gets its prefix before the policy, which hashes the inline scripts.
        ...(part === undefined
            ? [pagePolicyFile(), serviceWorkerFile()]
            : [serviceWorkerFile(), partPrefix(part), pagePolicyFile()]),
        resolverMapParts(),
        soundsFolder(),
        brotliCopies()
    ],
    vite: {
        plugins: [tailwindcss(), ...(part === undefined ? [] : [partClientPaths(part)])],
        // A script module of the build is always a file, never put into the
        // page: the browser keeps it between pages, and the markup holds no
        // address that only the script needs (the signup service, NEWS-04).
        // Other assets keep the default limit of Vite.
        build: {
            assetsInlineLimit: (file: string): boolean | undefined =>
                file.endsWith('.js') ? false : undefined
        }
    }
})
