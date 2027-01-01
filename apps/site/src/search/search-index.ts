import { readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pageFileOf, type ResolverMap } from '@dsebastien-website/resolver'
import type { AstroIntegration } from 'astro'
import * as pagefind from 'pagefind'
import { eachInPool } from '../../../plugin/src/publishing/pool.ts'
import { partOfBuild } from '../part/part.ts'
import { capFragments } from './fragment-cap.ts'
import { indexedHtml } from './index-text.ts'
import { FULL_TEXT_BASE } from './paths.ts'

// The full-text index of the search (SRCH-01, decision R63), written after
// each build: Pagefind indexes the built note pages and the pages of the
// canvases (issue 173), and only them, so the index holds what is published
// only. A note page marks what is indexed (`data-pagefind-body`: the title,
// the properties and the text; not the outline, the backlinks, the header
// and the footer) and the label of its note type (`data-pagefind-meta="type"`);
// the page of a canvas marks its title and the list of its cards, not the
// board (D18). The index reads no web address, no path of a file and no image
// (`index-text.ts`, R192). Each page is indexed under its canonical path. One index for
// all languages (spec v1 9.6.2). The fragment of a long page keeps the start
// of its text only (`fragment-cap.ts`, issue 275, R189).

/** The folder of the full-text index in the output of the build. */
const FULL_TEXT_FOLDER = FULL_TEXT_BASE.slice(1, -1)

/** The files of Pagefind that the site does not use: its interfaces and its highlight script. */
const UNUSED = /^pagefind-(?:ui|component-ui|modular-ui|highlight)\./u

/** The folders of the note pages and of the pages of the canvases in the output of the build. */
const INDEXED_PAGES = ['-/note/', '-/canvas/']

/** The most pages that Pagefind adds at once (issue 232): 4 are about 2 times faster on a real build, 8 gain nothing more. */
const ADDS_AT_ONCE = 4

/** The note pages and the pages of the canvases of a resolver map, by canonical path. */
export function indexedPagesOf(map: ResolverMap): [path: string, file: string][] {
    return Object.entries(map.pages)
        .map(([path, value]): [string, string] => [path, pageFileOf(value)])
        .filter(([, file]) => INDEXED_PAGES.some((folder) => file.startsWith(folder)))
}

/** Writes the full-text index of the note pages and the canvases of a built site into its output. */
export async function writeFullTextIndex(output: string): Promise<number> {
    const map = JSON.parse(
        await readFile(join(output, '-', 'resolver-map.json'), 'utf8')
    ) as ResolverMap
    const folder = join(output, ...FULL_TEXT_FOLDER.split('/'))
    await rm(folder, { recursive: true, force: true })
    // A part has an index of its own, in its language, with its addresses (prototype of issue 309).
    const part = partOfBuild()
    const { index, errors } = await pagefind.createIndex({
        forceLanguage: part?.language ?? 'en'
    })
    try {
        if (index === undefined) {
            throw new Error(`the full-text index cannot start: ${errors.join('; ')}`)
        }
        const pages = indexedPagesOf(map)
        // Issue 232: Pagefind adds 4 pages at once. Each read starts when the
        // one before it ends, and a page goes to Pagefind when its read ends,
        // so the pages reach it in page order (the same index), and the pool
        // checks the results in that order (the same first failure).
        let lastRead: Promise<unknown> = Promise.resolve()
        await eachInPool(
            pages,
            async ([path, file]) => {
                const read = lastRead.then(async () => await readFile(join(output, file), 'utf8'))
                lastRead = read.catch(() => undefined)
                const content = indexedHtml(await read)
                const added = await index.addHTMLFile({
                    url: `${part?.prefix ?? ''}${path}`,
                    content
                })
                return { file, added }
            },
            ({ file, added }) => {
                if (added.errors.length > 0) {
                    throw new Error(
                        `the page ${file} cannot be indexed: ${added.errors.join('; ')}`
                    )
                }
            },
            ADDS_AT_ONCE
        )
        const written = await index.writeFiles({ outputPath: folder })
        if (written.errors.length > 0) {
            throw new Error(`the full-text index cannot be written: ${written.errors.join('; ')}`)
        }
        for (const file of await readdir(folder)) {
            if (UNUSED.test(file)) await rm(join(folder, file))
        }
        await capFragments(folder)
        return pages.length
    } finally {
        await pagefind.close()
    }
}

/** The integration that writes the full-text index after a build. */
export function searchIndex(): AstroIntegration {
    return {
        name: 'search-index',
        hooks: {
            'astro:build:done': async ({ dir, logger }) => {
                const pages = await writeFullTextIndex(fileURLToPath(dir))
                logger.info(`full-text index of ${String(pages)} pages`)
            }
        }
    }
}
