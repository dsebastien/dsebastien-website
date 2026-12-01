import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AstroIntegration } from 'astro'
import {
    OFFLINE_PATH,
    RESOLVER_MAP_FILE,
    resolverMapFrom,
    SERVICE_WORKER_PATH,
    type ResolverMap
} from '@dsebastien-website/resolver'
import { compareEachCodePoint as compareCodePoints } from '../../../plugin/src/publishing/order.ts'
import { OFFLINE_FILE } from '../site-files.ts'
import { serviceWorker, serviceWorkerScript, workerSettings } from './service-worker.ts'

// The service worker of a build (issue 109, R118): after each build, the
// build writes `-/sw.js` with the version of the release and the files that
// the offline page loads, which the worker keeps with it. The version is a
// hash of the offline page (which names the style sheet, the scripts and the
// font of the build by their hashes) and of the code of the worker: a new
// shell or a new worker is a new version, which replaces the old one at once
// (BUILD-07). The paths of the published pages are in the version too: a
// release that adds or removes a note (a takedown, a guard) is a new
// version, whose worker asks the network for each kept page at its start and
// drops the ones that left (business rules 4 and 16).

/** The files of `/_astro/` that a page loads, in the order of the page, each once. */
export function filesOfPage(html: string): string[] {
    return [
        ...new Set(
            [...html.matchAll(/\s(?:href|src)="(\/_astro\/[^"]+)"/gu)].map(([, path = '']) => path)
        )
    ]
}

/**
 * The text of the service worker of a build, from its offline page and its
 * resolver map: the paths of its pages are in the version.
 */
export function workerOfBuild(offlinePage: string, map: ResolverMap): string {
    const shell = filesOfPage(offlinePage)
    const paths = Object.keys(map.pages).sort(compareCodePoints)
    const version = createHash('sha256')
        .update(serviceWorker.toString())
        .update('\n')
        .update(JSON.stringify(workerSettings('', OFFLINE_PATH, shell)))
        .update('\n')
        .update(offlinePage)
        .update('\n')
        .update(paths.join('\n'))
        .digest('hex')
        .slice(0, 16)
    return serviceWorkerScript(workerSettings(version, OFFLINE_PATH, shell))
}

/** The Astro integration that writes the service worker after each build. */
export function serviceWorkerFile(): AstroIntegration {
    return {
        name: 'service-worker',
        hooks: {
            'astro:build:done': async ({ dir }) => {
                const output = fileURLToPath(dir)
                const page = await readFile(join(output, ...OFFLINE_FILE.split('/')), 'utf8')
                const map = resolverMapFrom(
                    JSON.parse(await readFile(join(output, RESOLVER_MAP_FILE), 'utf8'))
                )
                await writeFile(
                    join(output, ...SERVICE_WORKER_PATH.slice(1).split('/')),
                    workerOfBuild(page, map)
                )
            }
        }
    }
}
